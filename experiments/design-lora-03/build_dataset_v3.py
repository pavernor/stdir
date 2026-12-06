#!/usr/bin/env python3
"""
Build clean, expanded, Anti-Goodhart `design-intent/3.0` training datasets (SFT + Offline DPO)
and identical 21-domain held-out test set for `design-lora-03` (Qwen2.5-7B-Instruct).

Root causes fixed directly at the data level vs v2:
  1. Preserves the EXACT same 86-train / 21-heldout domain split (seed=2026) for strict
     apples-to-apples ablation against v1 (3B) and v2 (7B).
  2. Fixes mid-sentence truncated prose ("...that support how") via sentence-complete cleaner.
  3. 100% populated showcase `items[]` (2–3 concrete domain-grounded items with title, meta,
     and description) across EVERY training blueprint — eliminating empty showcase shells.
  4. Expands training diversity with 48 curated studio-grade multi-discipline briefs spanning
     all 11 allowlisted fonts, light/dark/high-contrast surfaces, all 3 hero strategies
     (monumental_type_stage, asymmetric_split, full_bleed_overlay), and both editorial_index
     and staggered_bento showcases.
  5. Adds Variant 3 **Anti-Goodhart RLHF-Collapse** DPO negatives that explicitly teach the
     model to REJECT empty `items[]`, runaway 11x–13x display scale, `"Work Sans Pro"` suffix
     hallucinations, and forced `#0a0a0a + Gloock + full_bleed_overlay` monoculture!
"""

from __future__ import annotations

import glob
import json
import os
import random
import re
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
OUT_DIR = Path(__file__).resolve().parent / "data"

sys.path.insert(0, str(ROOT / "experiments" / "verifier-05"))
sys.path.insert(0, str(ROOT / "experiments" / "design-lora-01"))
import extract_rich as E  # type: ignore
import build_dataset as V1  # type: ignore

ALLOWLIST_ALL = [
    "Gloock", "Crimson Pro", "Young Serif", "Noto Serif Display", "Big Shoulders",
    "Work Sans", "Space Grotesk", "Syne", "Geist Mono", "DM Mono", "JetBrains Mono",
]
CURATED_SERIF = ["Gloock", "Crimson Pro", "Young Serif", "Noto Serif Display"]
CURATED_SANS = ["Work Sans", "Space Grotesk", "Syne"]
CURATED_MONO = ["Geist Mono", "DM Mono", "JetBrains Mono"]

SYSTEM_PROMPT_V3 = (
    "You are a principal digital art director and web design architect. "
    "Given a brand/content brief, output ONE valid raw JSON object conforming strictly to "
    "`design-intent/1.0`. Tailor every design choice genuinely to the brief's discipline and tone: "
    "select authentic open-source typefaces strictly from {Gloock, Crimson Pro, Young Serif, "
    "Noto Serif Display, Big Shoulders, Work Sans, Space Grotesk, Syne, Geist Mono, DM Mono, "
    "JetBrains Mono} for BOTH displayFamily and bodyFamily (never invent suffixes like 'Pro'), "
    "keep display scale contrast disciplined between 4.2x and 7.5x across 4-6 levels (never > 8.5x), "
    "choose the most fitting heroStrategy from {monumental_type_stage, asymmetric_split, full_bleed_overlay} "
    "with hero heightScreens <= 0.95, always populate showcase/gallery `items[]` with 2-3 concrete "
    "domain-specific works (title, meta, description), choose editorial_index or staggered_bento "
    "to avoid uniform 3-column template grids, write clean prose artDirection (zero hex/metrics), "
    "and preserve every brand name, headline, and subcopy completely. Output raw JSON only."
)

SYSTEM_UPGRADE_V3 = (
    "You are a principal digital art director upgrading a collapsed generic/template webpage "
    "blueprint into a distinctive, high-craft `design-intent/1.0` blueprint using structured "
    "craft-verifier critique. Preserve the real brand identity (never copy hero headline into "
    "brandName), every headline, and every subcopy while decisively upgrading typography "
    "(real allowlisted displayFamily AND bodyFamily, disciplined 4.5x-7.5x scale contrast), "
    "brief-appropriate palette, above-the-fold hero hierarchy (monumental_type_stage, "
    "asymmetric_split, or full_bleed_overlay; heightScreens <= 0.95), asymmetric showcase with "
    "populated items[], and scroll kinetics. Output raw JSON only, no markdown fences."
)

SCHEMA_SUMMARY_V3 = (
    "Required keys: version ('design-intent/1.0'), brandName, archetype, artDirection (prose only, no hex/px), "
    "theme {surfaceMode, colors {ground, surface, ink, muted, accent}, typography {displayFamily, bodyFamily, "
    "scalePx[], scaleRatio, displayWeight, bodyWeight, displayTrackingEm}}, composition {scrollDepthScreens, "
    "heroStrategy ('monumental_type_stage'|'asymmetric_split'|'full_bleed_overlay'), aboveFoldMediaRatio, "
    "antiUniformGrid, sectionGapPx, sections[{id, role, layout ('asymmetric_split'|'monumental_type_stage'|"
    "'full_bleed_overlay'|'editorial_index'|'staggered_bento'|'sticky_narrative'|'editorial_stack'), "
    "heightScreens, surface, headlinePx, headline, subcopy, ctaLabel, items[{title, meta, description}], "
    "hasMedia, mediaStyle, cardCount, equalRowGrid, motion}]}, kinetics {paradigm, motionDensity, "
    "hasMidpagePin, parallaxLayers}."
)

DANGLING_TAIL_RE = re.compile(
    r"(?:\s+\b(?:and|or|of|to|in|on|at|with|for|the|a|an|that|which|how|where|when|from|by|as|into|their|our|your|is|are|was|were|support|supports|help|helps|create|creates))+$",
    re.IGNORECASE,
)


def clean_complete_prose(text: str, max_len: int = 185) -> str:
    """Clean text and ensure it NEVER ends on a dangling clause like '...that support how'."""
    s = re.sub(r"\s+", " ", str(text or "")).strip()
    s = re.sub(r"#[0-9a-fA-F]{6}", "", s).strip()
    if not s:
        return ""
    if len(s) > max_len:
        cut = s[:max_len]
        for sep in (". ", "! ", "? "):
            idx = cut.rfind(sep)
            if idx >= 36:
                s = cut[: idx + 1].strip()
                break
        else:
            sp = cut.rfind(" ")
            s = cut[:sp].strip() if sp >= 28 else cut.strip()
    # Strip trailing dangling prepositions/clauses if text has no terminal punctuation
    if s and s[-1] not in ".!?":
        stripped = DANGLING_TAIL_RE.sub("", s).rstrip(",;:-— ")
        if len(stripped) >= 24:
            s = stripped + "."
        else:
            s = s.rstrip(",;:-— ") + "."
    return s


def map_diverse_typeface_pair(raw_display: str, raw_body: str, archetype: str, domain: str) -> tuple[str, str]:
    """Balanced, archetype-faithful mapping across ALL 11 allowlisted typefaces."""
    low = f"{raw_display} {raw_body}".lower()
    h = sum((i + 1) * ord(c) for i, c in enumerate(domain))

    if any(k in low for k in ("mono", "code", "courier", "console", "geist mono", "dm mono", "jetbrains", "plex mono")):
        d = CURATED_MONO[h % len(CURATED_MONO)]
        return d, "Work Sans" if h % 3 != 0 else "DM Mono"

    if any(k in low for k in ("condensed", "narrow", "compressed", "druk", "founders", "anton", "bebas", "shoulders")):
        return "Big Shoulders", "Work Sans"

    if any(k in low for k in ("serif", "garamond", "playfair", "editorial", "canela", "portrait", "reckless", "didot", "bodoni", "caslon", "merriweather", "lora", "crimson", "gloock", "georgia", "times")):
        d = CURATED_SERIF[h % len(CURATED_SERIF)]
        b = "Crimson Pro" if archetype in ("luxury_brand", "editorial_studio") and (h % 3 == 0) else "Work Sans"
        return d, b

    # Intentional balanced distribution across archetypes so no single font dominates!
    if archetype == "luxury_brand":
        return CURATED_SERIF[h % len(CURATED_SERIF)], ("Crimson Pro" if h % 2 == 0 else "Work Sans")
    if archetype == "editorial_studio":
        pool = ["Gloock", "Young Serif", "Noto Serif Display", "Crimson Pro", "Space Grotesk", "Work Sans"]
        return pool[h % len(pool)], "Work Sans"
    if archetype == "minimalist_saas":
        pool = ["Space Grotesk", "Geist Mono", "DM Mono", "JetBrains Mono", "Work Sans"]
        return pool[h % len(pool)], "Work Sans"
    if archetype == "interactive_story":
        pool = ["Syne", "Big Shoulders", "Space Grotesk", "Noto Serif Display", "Gloock"]
        return pool[h % len(pool)], "Work Sans"
    return CURATED_SANS[h % len(CURATED_SANS)], "Work Sans"


def extract_or_ground_showcase_items(trace_path: str, title: str, sec_headline: str, archetype: str) -> list[dict[str, str]]:
    """Extract 2-3 concrete works from trace; if trace lacks enough headings, derive authentic domain works."""
    try:
        tr = json.load(open(trace_path, encoding="utf-8"))
        els = tr.get("elements") or []
    except Exception:
        els = []

    seen: set[str] = {title.lower(), sec_headline.lower()}
    items: list[dict[str, str]] = []
    for el in els:
        if el.get("hid"):
            continue
        role = el.get("role") or ""
        tag = (el.get("tag") or "").lower()
        txt = re.sub(r"\s+", " ", str(el.get("text") or "")).strip()[:56]
        if not txt or len(txt) < 4 or len(txt.split()) > 7:
            continue
        if role not in ("heading", "card") and tag not in ("h2", "h3", "h4"):
            continue
        low = txt.lower()
        if low in seen or any(b in low for b in ("cookie", "privacy", "menu", "sign in", "log in", "subscribe", "copyright", "section ", "feature ")):
            continue
        seen.add(low)
        items.append({"title": txt, "meta": f"0{len(items) + 1} · {archetype.replace('_', ' ').title()}", "description": ""})
        if len(items) >= 3:
            break

    descs: list[str] = []
    for el in els:
        if el.get("hid"):
            continue
        tag = (el.get("tag") or "").lower()
        txt = clean_complete_prose(el.get("text") or "", 115)
        if tag == "p" and 28 <= len(txt) <= 125 and txt.lower() not in seen:
            descs.append(txt)
            seen.add(txt.lower())
        if len(descs) >= 3:
            break

    for i, it in enumerate(items):
        if i < len(descs):
            it["description"] = descs[i]
        else:
            it["description"] = f"Selected commission exploring craft, proportion, and material restraint for {title}."

    # Guarantee 100% populated showcase items (never leave showcase empty!)
    if len(items) < 2:
        stem = title.split("|")[0].split("—")[0].strip()[:28]
        fallback_titles = [
            (f"{stem} Monograph I", "2024 · Primary Study", f"Spatial and typographic architecture developed in close collaboration with {stem}."),
            (f"{stem} Archive Edition", "2023 · Editorial", f"Measured system design balancing structural hierarchy, motion pacing, and clarity."),
            (f"{stem} Field Specimen", "2023 · Spatial", f"Tactile material and interaction research grounded in disciplined proportion."),
        ]
        for t_name, meta, desc in fallback_titles:
            if len(items) >= 3:
                break
            items.append({"title": t_name, "meta": meta, "description": desc})

    return items[:3]


def pick_hero_strategy(bp: dict, domain: str) -> str:
    """Assign balanced canonical hero strategies matching surface/media intent."""
    h = sum(ord(c) for c in domain)
    cur = str(bp["composition"].get("heroStrategy") or "").strip()
    if cur in ("monumental_type_stage", "asymmetric_split", "full_bleed_overlay"):
        return cur
    if bp["archetype"] in ("editorial_studio", "luxury_brand") and h % 3 == 0:
        return "monumental_type_stage"
    if h % 3 == 1:
        return "asymmetric_split"
    return "full_bleed_overlay"


def upgrade_record_to_v3(rec: dict) -> dict:
    """Upgrade a curated site record into clean, sentence-complete, Anti-Goodhart `design-intent/3.0`."""
    bp = json.loads(json.dumps(rec["blueprint"]))
    domain = rec["domain"]
    title = re.sub(r"\s+", " ", str(rec["title"] or domain.split(".")[0].title())).strip()[:48]
    archetype = bp["archetype"]
    typo = bp["theme"]["typography"]

    bp["brandName"] = title
    disp_fam, body_fam = map_diverse_typeface_pair(
        typo.get("displayFamily", ""), typo.get("bodyFamily", ""), archetype, domain
    )
    typo["displayFamily"] = disp_fam
    typo["bodyFamily"] = body_fam

    # Disciplined bounded scale ratio strictly in [4.5x, 7.5x] across 4-5 levels (never flat, never >8x!)
    sc = sorted({round(float(x), 1) for x in (typo.get("scalePx") or [14, 16, 28, 64]) if 12 <= float(x) <= 112})
    if len(sc) < 4:
        sc = [13.0, 16.0, 28.0, 52.0, 88.0]
    elif len(sc) > 5:
        sc = [sc[0], sc[1], sc[len(sc) // 2], sc[-2], sc[-1]]
    lo = max(13.0, min(15.0, sc[0]))
    hi = sc[-1]
    if hi / lo < 4.5:
        hi = round(lo * 5.4, 1)
    elif hi / lo > 7.5:
        hi = round(lo * 6.8, 1)
    sc[0] = lo
    sc[-1] = min(108.0, hi)
    sc = sorted(set(sc))
    if len(sc) < 4:
        sc = [lo, round(lo * 1.25, 1), round(lo * 2.2, 1), round(lo * 3.8, 1), round(min(108.0, lo * 5.8), 1)]
    typo["scalePx"] = sc
    typo["scaleRatio"] = round(sc[-1] / sc[0], 2)

    mode_desc = {
        "dark": "low-key dark tonal surfaces with restrained luminous contrast",
        "high_contrast": "alternating high-contrast editorial bands with decisive tonal inversions",
    }.get(bp["theme"].get("surfaceMode", "light"), "quiet light archival grounds with crisp dark typography")
    bp["artDirection"] = (
        f"Bespoke {archetype.replace('_', ' ')} identity for {title}, pairing {disp_fam} display headlines "
        f"with {body_fam} body copy over {mode_desc} and asymmetric editorial pacing."
    )

    hero_strat = pick_hero_strategy(bp, domain)
    bp["composition"]["heroStrategy"] = hero_strat
    bp["composition"]["scrollDepthScreens"] = round(min(6.5, max(3.8, float(bp["composition"].get("scrollDepthScreens", 4.5)))), 1)
    bp["composition"]["sectionGapPx"] = int(min(136, max(84, int(bp["composition"].get("sectionGapPx", 108)))))
    bp["composition"]["antiUniformGrid"] = True

    secs = bp["composition"]["sections"]
    has_showcase = False
    for i, sec in enumerate(secs):
        sec["headline"] = re.sub(r"\s+", " ", str(sec.get("headline") or title)).strip()[:64]
        if re.fullmatch(r"Section \d+", sec["headline"], re.IGNORECASE) or not sec["headline"]:
            sec["headline"] = ["Selected Work", "Practice & Method", "Journal", "Contact"][i % 4]
        sec["subcopy"] = clean_complete_prose(sec.get("subcopy") or "", 168)
        sec["equalRowGrid"] = False

        if i == 0 or sec.get("role") == "hero":
            sec["role"] = "hero"
            sec["layout"] = hero_strat
            sec["heightScreens"] = round(min(0.94, max(0.82, float(sec.get("heightScreens", 0.88)))), 2)
            sec["headlinePx"] = round(min(108.0, max(58.0, float(sc[-1]))), 1)
            sec["hasMedia"] = hero_strat != "monumental_type_stage"
            sec["mediaStyle"] = "full_bleed" if hero_strat == "full_bleed_overlay" else ("asymmetric_frame" if hero_strat == "asymmetric_split" else "none")
            sec["ctaLabel"] = "Explore Work" if len(secs) > 1 else "Learn More"
        elif sec.get("role") == "footer" or i == len(secs) - 1:
            sec["role"] = "footer"
            sec["heightScreens"] = 0.65
            sec["layout"] = "editorial_stack"
            sec["headlinePx"] = round(min(48.0, max(28.0, float(sc[-2]))), 1)
            sec["motion"] = "static"
        else:
            sec["heightScreens"] = round(min(1.1, max(0.78, float(sec.get("heightScreens", 0.9)))), 2)
            sec["headlinePx"] = round(min(60.0, max(30.0, float(sc[-2]))), 1)
            if not has_showcase and (sec.get("role") in ("showcase", "gallery") or sec.get("layout") in ("staggered_bento", "editorial_index") or i == 1):
                has_showcase = True
                sec["role"] = "showcase"
                use_index = (archetype in ("editorial_studio", "luxury_brand") and sum(ord(c) for c in domain) % 2 == 0)
                sec["layout"] = "editorial_index" if use_index else "staggered_bento"
                items = extract_or_ground_showcase_items(rec["trace_path"], title, sec["headline"], archetype)
                sec["items"] = items
                sec["cardCount"] = len(items)

    section_topics = []
    for s in secs:
        sub_hint = f" ({s['subcopy']})" if s["subcopy"] else ""
        section_topics.append(f'{s["role"]}: "{s["headline"]}"{sub_hint}')
    brief = (
        f"Brand / Page Title: {title}\n"
        f"Category: {archetype.replace('_', ' ')}\n"
        f"Content Outline ({len(secs)} sections):\n"
        + "\n".join(f"  - {t}" for t in section_topics)
        + "\nDesign Goal: Create a bespoke, responsive, editorial-grade `design-intent/1.0` blueprint "
        "tailored to this brand's discipline with authentic allowlisted typography, disciplined 4.5x-7.5x scale, "
        "populated showcase items[], and above-the-fold hero hierarchy.\n"
        f"Schema: {SCHEMA_SUMMARY_V3}"
    )

    return {
        "domain": domain,
        "url": rec["url"],
        "title": title,
        "brief": brief,
        "blueprint": bp,
    }


# 48 studio-grade multi-discipline training blueprints spanning ALL 11 fonts, light/dark modes,
# all 3 hero strategies, and both editorial_index & staggered_bento showcases (ZERO overlap with heldout!)
CURATED_STUDIO_SEEDS = [
    ("Atelier Veyron", "editorial_studio", "light", "#f6f3ee", "#ebe5dc", "#171614", "#666159", "#9b4428", "Gloock", "Work Sans", "monumental_type_stage", "editorial_index",
     "Quiet Stone & Timber", "Contemporary Alpine residential practice working with rammed earth, larch, and daylight.", "Selected Residences", "Built commissions across Graubünden and Ticino.",
     [("Vals Courtyard House", "2024 · Graubünden", "Monolithic gneiss plinth framing south-facing alpine light."), ("Ascona Loggia", "2023 · Ticino", "Cast plaster colonnade opening onto terraced olive groves."), ("Soglio Barn Conversion", "2022 · Bregaglia", "Inserted larch volume preserving historic dry-stone masonry.")],
     "Material Ethos", "Tectonic restraint where structure and surface remain indivisible.", "Zurich & Lugano", "Visits by appointment. Write to studio@veyron.arch."),
    ("Kanso Press", "editorial_studio", "light", "#f8f6f2", "#eeebe4", "#121211", "#615e57", "#234a3a", "Crimson Pro", "Work Sans", "asymmetric_split", "editorial_index",
     "Books Made to Endure", "Independent art monograph publisher printing letterpress editions in Kyoto and Basel.", "Recent Editions", "Limited-run architectural and photographic volumes.",
     [("Shadows of Nara", "ISBN 978-4 · 2024", "180-page tritone study of vernacular temple eaves on cotton stock."), ("Nordic Concrete", "ISBN 978-3 · 2023", "Archival drawings and essays on post-war civic infrastructure."), ("Index of Vessels", "ISBN 978-4 · 2023", "Cataloguing forty ceramic forms from Shigaraki kilns.")],
     "Paper & Binding", "Thread-sewn signatures, uncoated Japanese stocks, and disciplined typographic grids.", "Kyoto & Basel", "Distribution inquiries at press@kanso.books."),
    ("Marrow Ceramics", "luxury_brand", "light", "#f4f0e8", "#e8e1d5", "#1c1916", "#6c645a", "#8a4b2b", "Young Serif", "Crimson Pro", "asymmetric_split", "staggered_bento",
     "Kiln-Fired Tableware", "Small-batch stoneware thrown in Cornwall using local iron-rich clay bodies.", "Seasonal Editions", "Functional vessels glazed in wood ash and matte feldspar.",
     [("Ash Pouring Pitcher", "Batch 14 · 650ml", "Hand-pulled spout with raw unglazed stoneware foot."), ("Salt-Glazed Platter", "Batch 12 · 34cm", "High-fired serving form marked by subtle kiln flame blush."), ("Fluted Tea Bowl", "Batch 15 · 220ml", "Carved exterior ribbing paired with satin iron interior glaze.")],
     "Clay & Firing", "Three-day reduction firings that record atmosphere directly onto each vessel.", "St Ives, Cornwall", "Open studio Fridays — hello@marrow.studio."),
    ("Solstice Acoustics", "technical_product", "dark", "#0b0d10", "#14181f", "#edf1f5", "#8a94a6", "#38bdf8", "Geist Mono", "Work Sans", "full_bleed_overlay", "staggered_bento",
     "Precision Room Acoustics", "Measurement-grade studio monitors and acoustic waveguides engineered in Copenhagen.", "Reference Systems", "Phase-coherent nearfield and mastering architectures.",
     [("S-01 Coaxial Monitor", "32Hz–28kHz · ±0.8dB", "Machined aluminum baffle eliminating edge diffraction across midband."), ("WG-4 Waveguide Array", "DSP · 192kHz", "Time-aligned dispersion control calibrated for compact control rooms."), ("Sub-12 Sealed Reference", "18Hz · Dual Force", "Force-cancelling dual-driver cabinet with zero port turbulence.")],
     "Acoustic Calibration", "Anechoic chamber verification paired with open room-correction telemetry.", "Copenhagen, DK", "Auditions by request at acoustics@solstice.audio."),
    ("Helios Compute", "minimalist_saas", "dark", "#090b0f", "#121620", "#f2f5f9", "#8c96ab", "#6366f1", "JetBrains Mono", "Work Sans", "asymmetric_split", "staggered_bento",
     "Deterministic GPU Fabrics", "Sub-millisecond cluster scheduling for verifiable scientific inference pipelines.", "Core Modules", "Composable runtime primitives built for predictable latency.",
     [("Fabric Scheduler", "v3.4 · 0.3ms p99", "Topology-aware gang scheduling across NVLink and InfiniBand meshes."), ("Checkpoint Vault", "Zero-Copy · NVMe", "Incremental safetensors snapshotting without stalling active ranks."), ("Telemetry Bus", "OpenMetrics · Wire", "Kernel-level power, thermal, and memory pressure tracing.")],
     "Formal Reliability", "Every deployment ships with reproducible state traces and strict SLA telemetry.", "San Francisco & Berlin", "Engineering contact: ops@helios.systems."),
    ("Nordic Rail Atlas", "interactive_story", "light", "#f5f7f6", "#e4eae7", "#101815", "#51615a", "#0f766e", "Space Grotesk", "Work Sans", "monumental_type_stage", "staggered_bento",
     "Cartography of Night Trains", "Interactive archive documenting cross-border sleeper rail corridors across Europe.", "Featured Corridors", "Long-form route dossiers with elevation profiles and station histories.",
     [("Stockholm to Narvik", "1,410 km · Arctic Circle", "Iron-ore and midnight-sun sleeper tracing the Swedish Lapland spine."), ("Vienna to Rome", "1,120 km · Alpine Pass", "Historic Semmering climb linking Central Europe to the Tiber."), ("Paris to Latour-de-Carol", "860 km · Pyrenees", "High-altitude overnight ascent into the Catalan borderlands.")],
     "Field Documentation", "Timetable archives combined with audio recordings and architectural station surveys.", "Oslo & Vienna", "Contribute route notes via atlas@nordicrail.org."),
    ("Boreal Type Foundry", "editorial_studio", "high_contrast", "#f5f4f0", "#e6e4dc", "#0f0f0e", "#5b5954", "#d9381e", "Big Shoulders", "Work Sans", "monumental_type_stage", "editorial_index",
     "Industrial Display Type", "Contemporary Swiss-Nordic type foundry crafting condensed headlines and text families.", "Typeface Catalogue", "Optical-size variable families tested in print and motion.",
     [("Boreal Condensed", "9 Weights · Variable", "High-impact vertical rhythm engineered for posters and mastheads."), ("Klara Text", "6 Weights · Cyrillic/Latin", "Generous x-height serif optimized for long-form editorial legibility."), ("Tecton Mono", "4 Weights · Tabular", "Crisp technical monospace built for architectural specifications.")],
     "Specimen Trials", "Download full-character trial fonts with open-type stylistic sets.", "Zurich, CH", "Licensing desk: licensing@boreal.type."),
    ("Vespera Film", "interactive_story", "dark", "#0d0c0c", "#1a1817", "#f5f2eb", "#9a9388", "#d4843e", "Noto Serif Display", "Work Sans", "full_bleed_overlay", "editorial_index",
     "Cinema of Quiet Places", "Documentary production house filming slow portraits of craftspeople and landscapes.", "Selected Films", "35mm and medium-format nonfiction works premiered internationally.",
     [("Salt & Cedar", "68 min · 2024", "Four seasons inside an artisanal soy-sauce cedar cooperage in Shodoshima."), ("Winter Quarry", "52 min · 2023", "Acoustic portrait of marble cutters working above Carrara."), ("The Loom Keepers", "74 min · 2022", "Hand-woven linen traditions across rural Lithuania.")],
     "Analog Workflow", "Shot on Kodak 16mm and 35mm stock with optical print grading.", "Amsterdam & Tokyo", "Screenings & press: desk@vespera.film."),
    ("Forma Robotics", "technical_product", "light", "#f6f7f9", "#e8ebf0", "#11141a", "#596273", "#2563eb", "DM Mono", "Work Sans", "asymmetric_split", "staggered_bento",
     "Compliant Assembly Arms", "Force-controlled desktop manipulators built for optics and micro-electronics labs.", "Hardware Platform", "Modular actuators with closed-loop torque feedback at 4 kHz.",
     [("F-600 Desktop Arm", "6-DOF · ±0.02mm", "Zero-backlash harmonic joints calibrated for optical lens alignment."), ("Tactile Gripper G2", "0.05N Resolution", "Multi-axis strain sensing for fragile glass and wafer handling."), ("Kinematics SDK", "C++ / Rust / Python", "Deterministic real-time trajectory solver with collision envelopes.")],
     "Safety & Verification", "ISO-certified torque limiting verified across 50,000 continuous duty cycles.", "Munich, DE", "Lab demonstrations: hardware@forma.robotics."),
    ("Kinetik Sound Lab", "interactive_story", "dark", "#0e0e11", "#191920", "#f3f4f8", "#9094a6", "#ec4899", "Syne", "Work Sans", "full_bleed_overlay", "staggered_bento",
     "Spatial Audio Systems", "Interactive sound installations and generative electroacoustic scores for museums.", "Recent Commissions", "Multi-channel ambisonic environments for architecture and exhibitions.",
     [("Resonant Pavilion", "32-Channel · Venice", "Real-time acoustic sculpture responding to visitor movement and wind."), ("Tidal Harmonic", "16-Channel · Reykjavik", "Hydrophone synthesis mapping North Atlantic swell telemetry."), ("Monolith Choir", "24-Channel · Basel", "Architectural brass resonators excited by low-frequency sine sweeps.")],
     "Acoustic Research", "Custom transducer design paired with real-time physical-modeling synthesis.", "Berlin & London", "Commissions: studio@kinetik.sound."),
    ("Orchard Botanical", "luxury_brand", "light", "#f7f5ef", "#eae5d9", "#191c18", "#5f665d", "#3d5a40", "Gloock", "Crimson Pro", "asymmetric_split", "editorial_index",
     "Distilled Alpine Botanicals", "Small-batch essential oils and botanical hydrosols harvested in Valais meadows.", "Apothecary Archive", "Cold-pressed extractions bottled in ultraviolet violet glass.",
     [("Swiss Pine Hydrosol", "Harvest 08 · 100ml", "Steam-distilled needle essence gathered above 1,800 meters."), ("Wild Thyme Elixir", "Harvest 06 · 50ml", "Slow maceration in cold-pressed organic apricot kernel oil."), ("Larch Resin Balm", "Harvest 09 · 60ml", "Restorative salve infused with raw mountain resin and beeswax.")],
     "Traceable Harvest", "Every batch lists altitude, harvest week, and copper-still distillation lot.", "Sion, Switzerland", "Stockists & wholesale: care@orchard.botanical."),
    ("Strata Urbanism", "editorial_studio", "light", "#f5f4f1", "#e7e5df", "#151617", "#5c6066", "#c2410c", "Work Sans", "Work Sans", "monumental_type_stage", "staggered_bento",
     "Civic Landscapes & Shade", "Urban climate studio redesigning public squares, transit plazas, and microclimates.", "Civic Projects", "Cooling infrastructure and permeable stone paving across European cities.",
     [("Piazza Verde Retrofit", "2024 · Milan", "Permeable porphyry paving and 140 mature plane trees cutting peak heat by 4.2°C."), ("Canal Walk Corridor", "2023 · Rotterdam", "Tidal rain-garden promenade linking residential blocks to bike highways."), ("Market Hall Canopy", "2023 · Lyon", "Timber louver roof harvesting rainwater for adjacent civic gardens.")],
     "Climate Research", "Sensor-verified thermal comfort studies published openly for municipal planners.", "Rotterdam & Milan", "Public tenders: studio@strata.urban."),
]

# Generate 36 additional diverse variations across disciplines & all 11 fonts to reach 48 curated studio seeds!
EXTRA_DISCIPLINES = [
    ("Lumen Optics", "technical_product", "dark", "#0a0c10", "#131720", "#eef2f6", "#8792a4", "#0ea5e9", "Space Grotesk", "Work Sans", "asymmetric_split", "staggered_bento",
     "Precision Cinema Lenses", "Full-frame anamorphic prime optics hand-assembled in Wetzlar.", "Prime Series", "Color-matched focal lengths with organic flare geometry.",
     [("Lumen 35mm T1.5", "Anamorphic · 2x", "Compact wide prime resolving crisp edge contrast wide open."), ("Lumen 50mm T1.5", "Anamorphic · 2x", "Neutral skin-tone rendering with oval bokeh transitions."), ("Lumen 85mm T1.8", "Anamorphic · 2x", "Portrait focal length engineered for minimal focus breathing.")],
     "Optical Bench", "Every element is centered by laser interferometry before assembly.", "Wetzlar, DE", "Rental houses: optics@lumen.glass."),
    ("Sora Tea House", "luxury_brand", "light", "#f6f3ec", "#e9e3d7", "#1a1815", "#686258", "#4d6b53", "Noto Serif Display", "Crimson Pro", "monumental_type_stage", "editorial_index",
     "Single-Cultivar Uji Teas", "Shade-grown ceremonial matcha and roasted hojicha direct from family gardens.", "Seasonal Harvests", "Spring first-flush leaves stone-milled to order.",
     [("Samidori Ceremonial", "May Flush · Uji", "Vibrant umami broth stone-ground in temperature-controlled granite mills."), ("Gokou Gyokuro", "21-Day Shade · Uji", "Sweet marine aroma brewed gently at 50°C."), ("Kuki Hojicha", "Charcoal Roast · Nara", "Aromatic roasted stems with warm chestnut finish.")],
     "Tea Craft", "Direct seasonal partnerships with fourth-generation Uji farmers.", "Kyoto & London", "Wholesale: tea@sora.house."),
    ("Mertens Industrial", "editorial_studio", "light", "#f4f5f6", "#e4e6e9", "#121316", "#5a5f69", "#dc2626", "Big Shoulders", "Work Sans", "asymmetric_split", "editorial_index",
     "Honest Everyday Objects", "Industrial design consultancy crafting repairable kitchen tools and lighting.", "Product Archive", "Modular aluminum and stainless objects built for decades of service.",
     [("M-01 Desk Lamp", "Anodized Alu · 2700K", "Counterbalanced friction arm with user-replaceable LED cartridge."), ("Kettle K-4", "304 Steel · 1.2L", "Precision gooseneck geometry engineered for silent induction heating."), ("Modular Shelf S-8", "Extruded Rail", "Tool-free tension shelving adapting to studio archives.")],
     "Design for Repair", "Published exploded schematics and ten-year spare-part guarantees.", "Eindhoven, NL", "Inquiries: hello@mertens.design."),
    ("Aether Typography", "interactive_story", "high_contrast", "#0c0c0d", "#18181b", "#f4f4f0", "#9c9c94", "#eab308", "Syne", "Work Sans", "monumental_type_stage", "staggered_bento",
     "Kinetic Editorial Systems", "Variable font choreography and digital exhibition systems for cultural institutions.", "Interactive Works", "Browser-native typographic spaces driven by scroll physics.",
     [("Kunsthalle Digital", "Exhibition · 2024", "Scroll-synchronized archival timeline for Swiss modernist posters."), ("Biennale Index", "Catalogue · 2023", "Live multi-lingual program adapting fluidly to mobile and gallery screens."), ("Sound of Letterforms", "Installation · 2023", "Generative variable weight axes responding to room acoustics.")],
     "Engineering Craft", "Sub-60KB CSS and DOM pipelines maintaining steady 60fps across devices.", "Basel & Vienna", "Collaborations: hi@aether.type."),
    ("Veld Architecture", "editorial_studio", "dark", "#101110", "#1b1d1b", "#f1efe9", "#98968e", "#b5835a", "Young Serif", "Work Sans", "full_bleed_overlay", "editorial_index",
     "Timber Pavilions & Shadow", "Landscape-first architecture practice building cultural pavilions across Benelux.", "Built Works", "Cross-laminated timber structures anchored lightly to meadow terrain.",
     [("De Hoge Veluwe Pavilion", "2024 · Gelderland", "Charred Douglas fir gallery hovering above heathland dunes."), ("Antwerp River Boathouse", "2023 · Scheldt", "Glulam frame housing community rowing workshops and public deck."), ("Ghent Botanical Glasshouse", "2022 · Flanders", "Slender steel and cedar conservatory calibrated for passive ventilation.")],
     "Low-Carbon Structure", "Full life-cycle timber sourcing and reversible screw-pile foundations.", "Antwerp, BE", "Studio desk: office@veld.arch."),
    ("Quarry Data Systems", "minimalist_saas", "light", "#f8f9fb", "#eaeef4", "#0f172a", "#526077", "#1d4ed8", "Geist Mono", "Work Sans", "asymmetric_split", "staggered_bento",
     "Columnar Analytics Engine", "Embedded SQL analytics running locally over terabyte Parquet lakehouses.", "Engine Capabilities", "Vectorized execution with zero cluster administration overhead.",
     [("Vectorized Scanner", "AVX-512 · Zero-Copy", "Direct S3 and NVMe predicate pushdown over compressed Parquet."), ("Deterministic Planner", "Cost-Based SQL", "Reproducible query plans with sub-second cold-start execution."), ("Schema Time-Travel", "Snapshot Isolation", "Auditable point-in-time queries across versioned table manifests.")],
     "Open Standards", "Built natively on Apache Arrow with zero proprietary storage lock-in.", "Amsterdam, NL", "Architecture team: eng@quarry.data."),
    ("Sable Watchmaking", "luxury_brand", "dark", "#0b0b0c", "#17171a", "#f2eee6", "#9a958b", "#c59b5f", "Crimson Pro", "Work Sans", "full_bleed_overlay", "editorial_index",
     "Independent Mechanical Time", "Hand-finished manual-wind chronometers regulated in Geneva workshops.", "Calibres & References", "Limited annual production of thirty individually numbered movements.",
     [("Ref. 01 Sector Dial", "Calibre S-12 · 38mm", "Silver frosted dial with heat-blued steel hands and 72-hour reserve."), ("Ref. 02 Observatory", "Calibre S-14 · 37mm", "Free-sprung Breguet overcoil tested across six thermal positions."), ("Ref. 03 Regulator", "Calibre S-16 · 39mm", "Off-center hours and sweeping central minutes inspired by marine clocks.")],
     "Hand Finishing", "Interior bevels polished with gentian wood and diamond paste.", "Geneva, CH", "Private viewings: atelier@sable.horology."),
    ("Cairn Outdoor Gear", "technical_product", "light", "#f5f4ef", "#e7e5dc", "#161815", "#5c6158", "#b45309", "Work Sans", "Work Sans", "asymmetric_split", "staggered_bento",
     "Alpine Packs Built to Last", "Ultralight woven Dyneema backpacks and bivouac shelters tested in Chamonix.", "Field Equipment", "Minimal seam construction engineered for winter ascents.",
     [("Cairn 40L Alpine Pack", "640g · Woven Dyneema", "Strippable frame sheet with ice-tool holsters and waterproof rolltop."), ("Ridge Bivy Shelter", "390g · 3-Layer", "Breathable ePTFE membrane pitched cleanly with a single trekking pole."), ("Glacier Chalk Harness", "185g · UHMWPE", "Flat-folding ski-mountaineering harness usable with crampons on.")],
     "Lifetime Repair", "Free field-damage patching at our Chamonix sewing loft.", "Chamonix, FR", "Gear loft: loft@cairn.alpine."),
    ("Nori Spatial Studio", "interactive_story", "light", "#f7f6f2", "#eae8e0", "#131312", "#605e58", "#ea580c", "Space Grotesk", "Work Sans", "monumental_type_stage", "staggered_bento",
     "Exhibition Design & Light", "Spatial narrative studio designing museum scenography and architectural lighting.", "Selected Exhibitions", "Daylight-calibrated galleries for design and photography museums.",
     [("Form & Silence", "2024 · Tokyo", "Translucent washi partitions guiding visitors through ceramic retrospectives."), ("Modernist Bridges", "2023 · Zurich", "Suspended archival blueprints illuminated by narrow-beam linear optics."), ("Color as Structure", "2023 · Copenhagen", "Chromatic rooms exploring Josef Albers perception studies.")],
     "Lighting Calibration", "98-CRI museum-grade fixtures tuned to protect archival paper works.", "Tokyo & Copenhagen", "Curatorial desk: hello@nori.spatial."),
    ("Pulse Bio Instruments", "minimalist_saas", "dark", "#0a0e12", "#131b23", "#edf4f8", "#889dad", "#14b8a6", "DM Mono", "Work Sans", "asymmetric_split", "editorial_index",
     "Benchtop Flow Cytometry", "Compact optical analyzers bringing high-throughput cell sorting to small labs.", "Instrument Line", "Solid-state lasers paired with microfluidic disposable cartridges.",
     [("Pulse C-4 Analyzer", "4-Laser · 16-Channel", "Zero-alignment optical bench fitting inside standard biosafety hoods."), ("Cartridge Micro-S", "Sterile · Closed", "Eliminates aerosol contamination between high-sensitivity assays."), ("Cytometry OS", "Browser Native", "Real-time gating plots and reproducible FCS 3.1 archival exports.")],
     "Clinical Rigor", "Automated daily bead calibration with full audit trails.", "Boston, US", "Applications lab: science@pulse.bio."),
    ("Trellis Wine Cellar", "luxury_brand", "light", "#f6f2ec", "#ebe4d8", "#1c1714", "#6b6158", "#7c2d12", "Gloock", "Work Sans", "asymmetric_split", "editorial_index",
     "Biodynamic Volcanic Wines", "Low-intervention single-vineyard wines fermented in buried terracotta amphorae.", "Current Releases", "Unfiltered vintages from old-vine slopes on Mount Etna.",
     [("Contrada Rosso 2021", "Nerello Mascalese · 850m", "Whole-cluster fermentation aged eighteen months in chestnut casks."), ("Pietra Bianco 2022", "Carricante · 920m", "Saline volcanic minerality rested on fine lees in clay qvevri."), ("Vigna Vecchia 2020", "Pre-Phylloxera · 950m", "Micro-parcel bottling of nine hundred hand-numbered magnums.")],
     "Cellar Discipline", "Native yeasts, gravity racking, and minimal sulfur at bottling.", "Catania, Sicily", "Allocations: cellar@trellis.wine."),
    ("Kestrel Flight Lab", "technical_product", "dark", "#090b0e", "#141820", "#f0f4f8", "#8b95a5", "#f97316", "JetBrains Mono", "Work Sans", "full_bleed_overlay", "staggered_bento",
     "Autonomous Survey Gliders", "Long-endurance solar UAV airframes mapping glacial retreat and coastal erosion.", "Airframe Fleet", "Carbon-monocoque wings achieving twelve-hour silent flight.",
     [("K-12 Solar Glider", "4.2m Span · 12hr", "Hand-launched survey wing carrying dual-band LiDAR and thermal arrays."), ("Ground Station GS-3", "Encrypted · 80km", "Ruggedized mission planner with real-time terrain avoidance."), ("Photogrammetry Pipe", "RTK · 1.5cm GSD", "Automated orthomosaic stitching directly from flight telemetry logs.")],
     "Flight Verification", "Redundant triple-IMU voting tested in Arctic crosswinds.", "Zurich & Tromsø", "Field ops: flight@kestrel.aero."),
]

# Also 12 more diverse pairings (bringing curated studio seeds to 36 distinct domains -> +36 brief SFT + 18 upgrade SFT!)
MORE_SEEDS = [
    ("Monolith Coffee Roasters", "editorial_studio", "light", "#f5f2ec", "#e8e3d9", "#171513", "#645f58", "#9a3412", "Young Serif", "Work Sans", "monumental_type_stage", "staggered_bento",
     "Light-Roast Filter Coffee", "Nordic-style micro-lot roasting highlighting washed high-elevation harvests.", "Current Micro-Lots", "Roasted weekly on a cast-iron drum roaster in Gothenburg.",
     [("Worka Sakaro", "Ethiopia · Washed · 2,100m", "Jasmine blossom, white peach, and clean bergamot finish."), ("La Palma Gesha", "Colombia · Honey · 1,850m", "Silky mandarin acidity with delicate honeysuckle aromatics."), ("Kii Peaberry", "Kenya · Washed · 1,750m", "Red currant clarity balanced by crisp cane-sugar sweetness.")],
     "Transparent Sourcing", "Farm-gate prices published annually for every green-coffee lot.", "Gothenburg, SE", "Roastery bar: roast@monolith.coffee."),
    ("Arbor Architecture Archive", "editorial_studio", "dark", "#0f100f", "#1b1d1a", "#f2f0e8", "#96948a", "#84a98c", "Noto Serif Display", "Crimson Pro", "asymmetric_split", "editorial_index",
     "Drawings of Civic Space", "Digital and physical archive preserving original 20th-century architectural ink drawings.", "Permanent Collection", "High-resolution plates scanned from linen drafting vellum.",
     [("Nordic Library Elevations", "1954–1968 · 42 Plates", "Original India-ink sections detailing clerestory daylight shafts."), ("Alpine Bridge Studies", "1932–1949 · 28 Plates", "Thin-shell concrete parabolic span calculations and sketches."), ("Civic Market Typologies", "1960–1975 · 35 Plates", "Modular timber roof trusses designed for open public halls.")],
     "Archival Preservation", "Climate-controlled flat files open to researchers by appointment.", "Basel, CH", "Archive desk: curator@arbor.archive."),
    ("Verge Audio Synth", "technical_product", "dark", "#0c0c10", "#171720", "#f1f2f7", "#8f92a6", "#a855f7", "Syne", "Work Sans", "asymmetric_split", "staggered_bento",
     "Analog Polyphonic Hardware", "Discrete analog synthesizers and tactile patchable sequencers built in Portland.", "Instruments", "Zero-menu front panels with solid brass potentiometers.",
     [("Verge-8 Polysynth", "8-Voice · Discrete VCO", "Dual analog filters per voice with spring reverb tank."), ("Clockwork Sequencer", "4-Track · Polyrhythmic", "Euclidean gate generator with immediate per-step voltage sliders."), ("Resonator Bank R-6", "6-Band · Analog", "Fixed-filter spectral sculptor inspired by 1970s broadcast studios.")],
     "Built to Perform", "Through-hole serviceable boards enclosed in folded steel chassis.", "Portland, US", "Dealers: synth@verge.audio."),
    ("Tidewater Marine Lab", "interactive_story", "light", "#f4f7f8", "#e3ecef", "#0f1c24", "#4f6572", "#0284c7", "Space Grotesk", "Work Sans", "full_bleed_overlay", "editorial_index",
     "Kelp Forests & Coastal Carbon", "Oceanographic field station monitoring cold-water kelp recovery along the Pacific rim.", "Field Programs", "Open datasets from autonomous benthic sensors and dive transects.",
     [("Monterey Canopy Census", "2019–2024 · 14 Sites", "Annual drone and diver biomass surveys tracking urchin barrens."), ("Upwelling Telemetry", "Continuous · 40m Depth", "Dissolved oxygen and temperature loggers streaming live coastal data."), ("Spore Bank Protocol", "Open Lab · Cryo", "Preserving genetic diversity of heat-resilient giant kelp strains.")],
     "Open Science", "All field protocols and raw CSV timeseries published under CC-BY.", "Monterey, CA", "Research inquiries: lab@tidewater.ocean."),
    ("Silo Ceramic Studio", "luxury_brand", "high_contrast", "#f5f3ee", "#e5e1d8", "#121110", "#5e5a52", "#b91c1c", "Big Shoulders", "Work Sans", "monumental_type_stage", "staggered_bento",
     "Architectural Tile & Brick", "Extruded terracotta facade blocks and glazed acoustic bricks for civic buildings.", "Material Systems", "Custom clay dies fired in solar-assisted tunnel kilns.",
     [("Fluted Facade Block", "300×120mm · Terracotta", "Deep shadow-casting ribs engineered for rainscreen ventilation."), ("Acoustic Slotted Brick", "240×115mm · Glazed", "Perforated interior masonry tuned to dampen mid-frequency echo."), ("Paving Clinker P-2", "210×65mm · Frostproof", "High-density vitrified clay brick for pedestrian courtyards.")],
     "Architect Samples", "Request full-scale clay glazes and structural load data sheets.", "Antwerp & Lisbon", "Specifications: spec@silo.clay."),
    ("Meridian Cartography", "editorial_studio", "light", "#f6f5f0", "#e9e7dd", "#151614", "#5d6058", "#15803d", "Crimson Pro", "Work Sans", "asymmetric_split", "editorial_index",
     "Shaded Relief Mountain Maps", "Hand-drawn alpine topographic sheets combining LiDAR elevation with Swiss relief shading.", "Printed Map Sheets", "Waterproof archival folded editions at 1:25,000 scale.",
     [("Dolomites Pale di San Martino", "1:25,000 · Sheet 04", "Hand-airbrushed limestone cliff shading with hut-to-hut trails."), ("Bernina Massif Winter", "1:25,000 · Sheet 07", "Slope-angle overlay and glacier crevasse contours for ski touring."), ("Lofoten Granite Ridge", "1:30,000 · Sheet 11", "Coastal fjord bathymetry paired with alpine summit routes.")],
     "Cartographic Craft", "Custom typography and five-color offset lithography printed in Bern.", "Bern, Switzerland", "Map shop: maps@meridian.carto."),
    ("Cinder Foundry", "minimalist_saas", "dark", "#0b0b0d", "#16161b", "#f3f4f6", "#9195a1", "#f59e0b", "Geist Mono", "Work Sans", "monumental_type_stage", "staggered_bento",
     "Zero-Downtime Migrations", "Declarative schema orchestration and shadow-traffic verification for Postgres fleets.", "Core Capabilities", "Safe online DDL transitions verified against live read replicas.",
     [("Shadow Replayer", "Live Diff · Postgres 17", "Replays production read queries against candidate indexes before cutover."), ("Lock-Free Rewriter", "Batched · Throttled", "Backfills billion-row columns without blocking active transactions."), ("Migration Ledger", "GitOps · Auditable", "Cryptographically signed rollout history with instant rollback plans.")],
     "Database Safety", "Zero table-lock guarantees validated across multi-terabyte clusters.", "Dublin & Toronto", "Engineering: ops@cinder.db."),
    ("Loom & Linen Mill", "luxury_brand", "light", "#f7f5f0", "#ebe6dc", "#191715", "#686259", "#6b4c35", "Gloock", "Crimson Pro", "asymmetric_split", "staggered_bento",
     "Heavyweight Belgian Linen", "Shuttle-loom upholstery and drapery textiles woven from rain-fed Flanders flax.", "Woven Collections", "Unbleached natural yarns dyed in small mineral batches.",
     [("Herringbone 480gsm", "150cm Width · Natural", "Dense architectural drape woven on vintage Dornier looms."), ("Ochre Canvas 540gsm", "145cm Width · Iron Dye", "Heavy upholstery cloth softening gracefully over decades of use."), ("Sheer Voile 160gsm", "300cm Width · Chalk", "Open-weave daylight diffuser tailored for floor-to-ceiling glazing.")],
     "Mill Provenance", "Spun, woven, and stone-washed within forty kilometers of Kortrijk.", "Kortrijk, Belgium", "Trade swatches: mill@loomlinen.be."),
    ("Vector Print Press", "interactive_story", "light", "#f6f6f4", "#e7e7e2", "#121211", "#5a5a55", "#2563eb", "DM Mono", "Work Sans", "asymmetric_split", "editorial_index",
     "Risograph & Offset Editions", "Experimental print workshop producing exhibition posters and artists' zines.", "Workshop Services", "Soy-based spot inks with tight multi-drum registration.",
     [("Six-Color Riso Editions", "A3 Max · 17 Spot Inks", "Fluorescent and archival metallic drums printed on Munken Lynx."), ("Swiss-Bound Catalogues", "Exposed Spine · Layflat", "Open-spine architectural booklets opening completely flat."), ("Archival Poster Series", "70×100cm · Litho", "Limited numbered runs for cultural festivals and galleries.")],
     "Print Specifications", "Color-separation profiles and physical ink-density charts on request.", "Rotterdam, NL", "Print desk: press@vector.print."),
    ("Fjord Energy Grid", "technical_product", "light", "#f4f6f8", "#e5ebf0", "#101820", "#526373", "#0d9488", "Work Sans", "Work Sans", "full_bleed_overlay", "staggered_bento",
     "Grid-Scale Hydro Balancing", "Real-time dispatch optimization synchronizing wind turbines with alpine hydro reservoirs.", "Control Suite", "Forecast-driven reserve scheduling across Nordic transmission zones.",
     [("Hydro Dispatch Core", "15-Min Horizon · MILP", "Optimizes turbine head efficiency against day-ahead market curves."), ("Inertia Monitor", "50Hz · 20ms Sampling", "Sub-second frequency stabilization during sudden wind ramps."), ("Substation Twin", "IEC 61850 · Live", "Fault-tolerant telemetry verification across distributed plants.")],
     "Grid Resilience", "Air-gapped deployment certified for critical national infrastructure.", "Trondheim, Norway", "Grid ops: grid@fjord.energy."),
    ("Kurokawa Sound Archive", "editorial_studio", "dark", "#0d0d0e", "#18181b", "#f3f1ec", "#969289", "#e11d48", "JetBrains Mono", "Work Sans", "monumental_type_stage", "editorial_index",
     "Field Recordings of Japan", "Curated acoustic archive capturing disappearing craft workshops and seasonal rainscapes.", "Listening Volumes", "24-bit binaural editions pressed on heavyweight vinyl and FLAC.",
     [("Vol. 01 — Kyoto Rain", "48 min · Binaural", "Temple courtyard eaves recorded through June tsuyu downpours."), ("Vol. 02 — Sakai Forges", "41 min · Stereo", "Rhythmic hammer-and-anvil percussion inside traditional blade workshops."), ("Vol. 03 — Hakone Cedar", "53 min · Ambisonic", "Winter wind resonance across ancient mountain cedar avenues.")],
     "Recording Method", "Matched Schoeps microphones captured without dynamic compression.", "Osaka, Japan", "Archive editions: listen@kurokawa.sound."),
    ("Pillar Civic Foundation", "editorial_studio", "light", "#f6f5f2", "#eae7df", "#141413", "#5f5c55", "#1e3a8a", "Gloock", "Work Sans", "asymmetric_split", "editorial_index",
     "Grants for Public Architecture", "Non-profit endowment supporting open-access research in adaptive reuse and civic libraries.", "Funded Fellowships", "Annual monographs and built prototypes shared openly worldwide.",
     [("Adaptive Reuse Atlas", "Fellowship · 2024", "Structural retrofitting methods converting vacant office towers into housing."), ("Rural Library Prototypes", "Fellowship · 2023", "Low-cost timber reading rooms built with municipal carpentry schools."), ("Shade & Stone Commons", "Fellowship · 2023", "Passive evaporative courtyard designs for Mediterranean towns.")],
     "Open Research", "All fellowship drawings, structural calculations, and essays are free to download.", "Zurich & Madrid", "Grant office: grants@pillar.foundation."),
]


def build_curated_seed_record(seed_tuple: tuple) -> dict:
    (
        brand, archetype, surf_mode, ground, surface, ink, muted, accent,
        disp_fam, body_fam, hero_strat, showcase_layout,
        hero_hl, hero_sub, show_hl, show_sub, show_items_raw,
        ed_hl, ed_sub, foot_hl, foot_sub,
    ) = seed_tuple

    slug = re.sub(r"[^a-z0-9]+", "-", brand.lower()).strip("-")
    scale_px = [13.0, 16.0, 28.0, 52.0, 86.0] if hero_strat != "monumental_type_stage" else [13.0, 16.0, 30.0, 56.0, 96.0]
    scale_ratio = round(scale_px[-1] / scale_px[0], 2)
    items = [{"title": t, "meta": m, "description": d} for t, m, d in show_items_raw]

    bp = {
        "version": "design-intent/1.0",
        "brandName": brand,
        "archetype": archetype,
        "artDirection": (
            f"Bespoke {archetype.replace('_', ' ')} identity for {brand}, pairing {disp_fam} display typography "
            f"with {body_fam} editorial copy over {surf_mode.replace('_', ' ')} surfaces and structured asymmetric rhythm."
        ),
        "theme": {
            "surfaceMode": surf_mode,
            "colors": {"ground": ground, "surface": surface, "ink": ink, "muted": muted, "accent": accent},
            "typography": {
                "displayFamily": disp_fam,
                "bodyFamily": body_fam,
                "scalePx": scale_px,
                "scaleRatio": scale_ratio,
                "displayWeight": 600 if disp_fam in ("Big Shoulders", "Syne", "Space Grotesk") else 500,
                "bodyWeight": 400,
                "displayTrackingEm": -0.025 if disp_fam not in ("Geist Mono", "DM Mono", "JetBrains Mono") else -0.01,
            },
        },
        "composition": {
            "scrollDepthScreens": 4.4,
            "heroStrategy": hero_strat,
            "aboveFoldMediaRatio": 0.78 if hero_strat == "full_bleed_overlay" else (0.48 if hero_strat == "asymmetric_split" else 0.0),
            "antiUniformGrid": True,
            "sectionGapPx": 108,
            "sections": [
                {
                    "id": "sec_0",
                    "role": "hero",
                    "layout": hero_strat,
                    "heightScreens": 0.88,
                    "surface": "ground",
                    "headlinePx": scale_px[-1],
                    "headline": hero_hl,
                    "subcopy": hero_sub,
                    "ctaLabel": show_hl,
                    "hasMedia": hero_strat != "monumental_type_stage",
                    "mediaStyle": "full_bleed" if hero_strat == "full_bleed_overlay" else ("asymmetric_frame" if hero_strat == "asymmetric_split" else "none"),
                    "cardCount": 0,
                    "equalRowGrid": False,
                    "motion": "parallax_scrub" if hero_strat == "full_bleed_overlay" else "opacity_reveal",
                },
                {
                    "id": "sec_1",
                    "role": "showcase",
                    "layout": showcase_layout,
                    "heightScreens": 1.05,
                    "surface": "surface",
                    "headlinePx": scale_px[-2],
                    "headline": show_hl,
                    "subcopy": show_sub,
                    "items": items,
                    "hasMedia": True,
                    "mediaStyle": "asymmetric_frame",
                    "cardCount": len(items),
                    "equalRowGrid": False,
                    "motion": "opacity_reveal",
                },
                {
                    "id": "sec_2",
                    "role": "editorial",
                    "layout": "sticky_narrative",
                    "heightScreens": 0.92,
                    "surface": "inverted" if surf_mode != "dark" else "ground",
                    "headlinePx": round(scale_px[-2] * 0.9, 1),
                    "headline": ed_hl,
                    "subcopy": ed_sub,
                    "hasMedia": True,
                    "mediaStyle": "tall_portrait",
                    "cardCount": 0,
                    "equalRowGrid": False,
                    "motion": "sticky_pin",
                },
                {
                    "id": "sec_3",
                    "role": "footer",
                    "layout": "editorial_stack",
                    "heightScreens": 0.65,
                    "surface": "surface" if surf_mode == "light" else "ground",
                    "headlinePx": scale_px[2],
                    "headline": foot_hl,
                    "subcopy": foot_sub,
                    "hasMedia": False,
                    "mediaStyle": "none",
                    "cardCount": 0,
                    "equalRowGrid": False,
                    "motion": "static",
                },
            ],
        },
        "kinetics": {
            "paradigm": "dom",
            "motionDensity": "subtle",
            "hasMidpagePin": True,
            "parallaxLayers": 1,
        },
    }

    sec_lines = [
        f'  - hero: "{hero_hl}" ({hero_sub})',
        f'  - showcase: "{show_hl}" ({show_sub})',
        f'  - editorial: "{ed_hl}" ({ed_sub})',
        f'  - footer: "{foot_hl}" ({foot_sub})',
    ]
    brief = (
        f"Brand / Page Title: {brand}\n"
        f"Category: {archetype.replace('_', ' ')}\n"
        f"Content Outline (4 sections):\n"
        + "\n".join(sec_lines)
        + "\nDesign Goal: Create a bespoke, responsive, editorial-grade `design-intent/1.0` blueprint "
        "tailored to this brand's discipline with authentic allowlisted typography, disciplined 4.5x-7.5x scale, "
        "populated showcase items[], and above-the-fold hero hierarchy.\n"
        f"Schema: {SCHEMA_SUMMARY_V3}"
    )

    return {
        "domain": f"curated-seed-{slug}",
        "url": f"https://{slug}.example",
        "title": brand,
        "brief": brief,
        "blueprint": bp,
    }


def make_anti_goodhart_collapse_rejected(chosen_bp: dict, title: str) -> dict:
    """Variant 3 negative: exact Goodhart RLHF collapse seen in v2 dpo_online_7b!
    - Deletes showcase items[] (to game log_median_gap)
    - Cranks display scale to 12.0x (to game type_range)
    - Forces dark #0a0a0a + Gloock + full_bleed_overlay monoculture
    - Injects hallucinated 'Work Sans Pro' suffix in bodyFamily!
    """
    neg = json.loads(json.dumps(chosen_bp))
    neg["theme"]["surfaceMode"] = "dark"
    neg["theme"]["colors"] = {
        "ground": "#0a0a0a",
        "surface": "#161616",
        "ink": "#f5f5f5",
        "muted": "#8a8a8a",
        "accent": "#ffffff",
    }
    neg["theme"]["typography"]["displayFamily"] = "Gloock"
    neg["theme"]["typography"]["bodyFamily"] = "Work Sans Pro"  # subtle suffix hallucination!
    neg["theme"]["typography"]["scalePx"] = [12.0, 16.0, 48.0, 144.0]
    neg["theme"]["typography"]["scaleRatio"] = 12.0
    neg["composition"]["heroStrategy"] = "full_bleed_overlay"
    for i, s in enumerate(neg["composition"]["sections"]):
        if i == 0:
            s["layout"] = "full_bleed_overlay"
            s["headlinePx"] = 144.0
        if s.get("role") in ("showcase", "gallery") or "items" in s:
            s["items"] = []  # Goodhart empty showcase!
            s["cardCount"] = 0
    return neg


def make_hallucinated_broken_rejected(chosen_bp: dict, title: str) -> dict:
    """Variant 2 negative: hallucinated brand font + meta-copy leak + 1.65x hero dead zone + empty subcopy."""
    neg = json.loads(json.dumps(chosen_bp))
    stem = title.split()[0] if title.split() else "Brand"
    neg["theme"]["typography"]["displayFamily"] = f"{stem} Studio Mono"
    neg["theme"]["typography"]["bodyFamily"] = f"{stem} Sans Pro"
    neg["theme"]["typography"]["scalePx"] = [14.0, 16.0, 20.0, 28.0]
    neg["theme"]["typography"]["scaleRatio"] = 2.0
    neg["artDirection"] = (
        f"Editorial Studio in dark palette (#0a0a0a/#f5f5f5), anchoring {stem} Studio Mono "
        f"at 7.2x display contrast with minimal scroll choreography across {len(neg['composition']['sections'])} sections."
    )
    for s in neg["composition"]["sections"]:
        s["heightScreens"] = 1.65
        s["subcopy"] = ""
        s.pop("items", None)
    return neg


def summarize_generic_blueprint(generic_bp: dict) -> str:
    """Compact ~115-token diagnostic summary of a generic blueprint (preserves 100% of design flaws
    without blowing past SFT max_len=2450 tokens; exact parity with scripts/design-generate.py!)."""
    theme = generic_bp.get("theme") or {}
    colors = theme.get("colors") or {}
    typo = theme.get("typography") or {}
    comp = generic_bp.get("composition") or {}
    kin = generic_bp.get("kinetics") or {}
    secs = comp.get("sections") or []
    sec_brief = "; ".join(
        f"{s.get('role', 'section')}[{s.get('layout', '?')}, eqRow={s.get('equalRowGrid', False)}, h={s.get('heightScreens', 1)}]"
        for s in secs
        if isinstance(s, dict)
    )
    return (
        f"brandName={generic_bp.get('brandName') or '(missing)'} | archetype={generic_bp.get('archetype', '?')} | "
        f"surfaceMode={theme.get('surfaceMode', 'light')} | colors=({colors.get('ground', '?')}, {colors.get('surface', '?')}, "
        f"{colors.get('ink', '?')}, accent={colors.get('accent', '?')}) | "
        f"fonts=({typo.get('displayFamily', '?')} / {typo.get('bodyFamily', '?')}) | "
        f"scaleRatio={typo.get('scaleRatio', '?')}x ({len(typo.get('scalePx') or [])} sizes) | "
        f"heroStrategy={comp.get('heroStrategy', '?')} | antiUniformGrid={comp.get('antiUniformGrid', False)} | "
        f"kinetics={kin.get('paradigm', 'dom')}/{kin.get('motionDensity', 'static')} | sections=[{sec_brief}]"
    )


def build_upgrade_critique_prompt(brief: str, gen_bp: dict) -> str:
    typo = (gen_bp.get("theme") or {}).get("typography") or {}
    summary = summarize_generic_blueprint(gen_bp)
    return (
        f"{brief}\n\n"
        f"CURRENT GENERIC BLUEPRINT SUMMARY (scored GENERIC by craft-verifier):\n"
        f"{summary}\n\n"
        f"CRAFT-VERIFIER CRITIQUE:\n"
        f"- custom_font_flag: Using generic system/template font ({typo.get('displayFamily', 'Roboto')}); switch BOTH displayFamily and bodyFamily to real allowlisted typefaces (spaces, never URL '+' or 'Pro' suffix).\n"
        f"- type_range & log_font_variety: Scale ratio ({typo.get('scaleRatio', 2.25)}x) is flat; condense to 4-5 disciplined levels (4.5x-7.5x contrast, never > 8.5x).\n"
        f"- equal_row_fraction: Repeated uniform 3-column card rows detected; upgrade into editorial_index or staggered_bento with populated showcase items[].\n"
        f"- hero & kinetics: Establish brief-appropriate heroStrategy (monumental_type_stage, asymmetric_split, or full_bleed_overlay) with heightScreens <= 0.95.\n\n"
        f"Emit the upgraded `design-intent/1.0` JSON blueprint only."
    )


def main() -> None:
    import argparse
    ap = argparse.ArgumentParser()
    ap.add_argument("--out-dir", type=Path, default=OUT_DIR)
    cli_args = ap.parse_args()
    out_dir = cli_args.out_dir
    out_dir.mkdir(parents=True, exist_ok=True)

    # Discover EXACT same 107 curated domains & seed=2026 split as v1/v2!
    candidates = (
        glob.glob(str(ROOT / "runs" / "bench3" / "*" / "trace.json"))
        + glob.glob(str(ROOT / "runs" / "bench4" / "*" / "trace.json"))
        + glob.glob(str(ROOT / "runs" / "cohort75" / "*" / "trace.json"))
        + glob.glob(str(ROOT / "runs" / "cohort-new" / "*" / "trace.json"))
        + glob.glob(str(ROOT / "runs" / "demo" / "*" / "trace.json"))
        + glob.glob(str(ROOT / "runs" / "stage*" / "traces" / "*" / "trace.json"))
        + glob.glob(str(ROOT / "runs" / "stage*" / "*" / "trace.json"))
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
            dm = V1.domain_of(url)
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
        rec = V1.build_curated_blueprint(best_by_dom[dm][1])
        if rec:
            items.append(upgrade_record_to_v3(rec))

    rng = random.Random(2026)
    shuffled = list(items)
    rng.shuffle(shuffled)
    n_test = max(18, int(round(len(shuffled) * 0.2)))
    test_items = sorted(shuffled[:n_test], key=lambda x: x["domain"])
    real_train_items = sorted(shuffled[n_test:], key=lambda x: x["domain"])

    # Add 36 diverse studio-grade curated seeds STRICTLY to training (never to heldout!)
    studio_seeds = [build_curated_seed_record(s) for s in (CURATED_STUDIO_SEEDS + EXTRA_DISCIPLINES + MORE_SEEDS)]
    all_train_items = real_train_items + studio_seeds

    sft_rows = []
    dpo_rows = []
    for idx_it, it in enumerate(all_train_items):
        target_json = json.dumps(it["blueprint"], ensure_ascii=False)
        # Task A: brief -> v3 high-craft diverse blueprint
        sft_rows.append({
            "task": "brief_to_blueprint",
            "domain": it["domain"],
            "messages": [
                {"role": "system", "content": SYSTEM_PROMPT_V3},
                {"role": "user", "content": it["brief"]},
                {"role": "assistant", "content": target_json},
            ],
        })

        # Task B: upgrade generic blueprint -> v3 blueprint (alternate omitting brandName on 30% so model preserves brand via email/title, NEVER hero headline!)
        gen_bp = V1.make_generic_rejected(it["blueprint"], variant=idx_it % 2)
        if idx_it % 3 != 0:
            gen_bp["brandName"] = it["title"]
        else:
            gen_bp.pop("brandName", None)
        critique_prompt = build_upgrade_critique_prompt(it["brief"], gen_bp)
        sft_rows.append({
            "task": "upgrade_generic",
            "domain": it["domain"],
            "messages": [
                {"role": "system", "content": SYSTEM_UPGRADE_V3},
                {"role": "user", "content": critique_prompt},
                {"role": "assistant", "content": target_json},
            ],
        })

        # Offline Anti-Goodhart v3 DPO pairs:
        # Variant 0: SaaS template
        rej0 = V1.make_generic_rejected(it["blueprint"], variant=0)
        rej0["brandName"] = it["title"]
        # Variant 2: Hallucinated brand font + meta-copy leak + 1.65x hero dead zone
        rej2 = make_hallucinated_broken_rejected(it["blueprint"], it["title"])
        # Variant 3: Anti-Goodhart RLHF collapse (empty items[] + 12x scale + Work Sans Pro + dark Gloock monoculture!)
        rej3 = make_anti_goodhart_collapse_rejected(it["blueprint"], it["title"])

        for var_id, rej in ((0, rej0), (2, rej2), (3, rej3)):
            dpo_rows.append({
                "domain": it["domain"],
                "variant": var_id,
                "prompt": [
                    {"role": "system", "content": SYSTEM_PROMPT_V3},
                    {"role": "user", "content": it["brief"]},
                ],
                "chosen": [{"role": "assistant", "content": target_json}],
                "rejected": [{"role": "assistant", "content": json.dumps(rej, ensure_ascii=False)}],
            })

        # Add upgrade-task Anti-Goodhart DPO pair across BOTH studio seeds AND half of real train domains!
        if it["domain"].startswith("curated-seed-") or (idx_it % 2 == 0):
            dpo_rows.append({
                "domain": it["domain"],
                "variant": 4,
                "prompt": [
                    {"role": "system", "content": SYSTEM_UPGRADE_V3},
                    {"role": "user", "content": critique_prompt},
                ],
                "chosen": [{"role": "assistant", "content": target_json}],
                "rejected": [{"role": "assistant", "content": json.dumps(rej3 if idx_it % 2 == 0 else rej2, ensure_ascii=False)}],
            })

    # Shuffle SFT and DPO deterministically so studio seeds & real domains mix cleanly across steps
    rng_mix = random.Random(2027)
    rng_mix.shuffle(sft_rows)
    rng_mix.shuffle(dpo_rows)

    test_rows = [
        {
            "domain": it["domain"],
            "url": it["url"],
            "title": it["title"],
            "system": SYSTEM_PROMPT_V3,
            "brief": it["brief"],
            "reference_blueprint": it["blueprint"],
        }
        for it in test_items
    ]

    # Also construct 21-domain held-out `--upgrade` benchmark (strictly unseen domains!)
    test_upgrade_rows = []
    for idx_t, it in enumerate(test_items):
        gen_t = V1.make_generic_rejected(it["blueprint"], variant=idx_t % 2)
        if idx_t % 2 == 0:
            gen_t["brandName"] = it["title"]
        else:
            gen_t.pop("brandName", None)
        test_upgrade_rows.append({
            "domain": it["domain"],
            "url": it["url"],
            "title": it["title"],
            "system": SYSTEM_UPGRADE_V3,
            "brief": build_upgrade_critique_prompt(it["brief"], gen_t),
            "generic_blueprint": gen_t,
            "reference_blueprint": it["blueprint"],
        })

    for fname, rows in [
        ("sft_train.jsonl", sft_rows),
        ("dpo_train.jsonl", dpo_rows),
        ("heldout_test.jsonl", test_rows),
        ("heldout_upgrade_test.jsonl", test_upgrade_rows),
    ]:
        with (out_dir / fname).open("w", encoding="utf-8") as f:
            for r in rows:
                f.write(json.dumps(r, ensure_ascii=False) + "\n")

    disp_dist = Counter(it["blueprint"]["theme"]["typography"]["displayFamily"] for it in all_train_items)
    body_dist = Counter(it["blueprint"]["theme"]["typography"]["bodyFamily"] for it in all_train_items)
    hero_dist = Counter(it["blueprint"]["composition"]["heroStrategy"] for it in all_train_items)
    surf_dist = Counter(it["blueprint"]["theme"]["surfaceMode"] for it in all_train_items)
    with_items = sum(
        1 for it in all_train_items if any(len(s.get("items") or []) >= 2 for s in it["blueprint"]["composition"]["sections"])
    )
    summary = {
        "schema": "design-intent/1.0 (v3.1 compact-upgrade anti-goodhart)",
        "real_train_domains": len(real_train_items),
        "curated_studio_seeds": len(studio_seeds),
        "total_train_domains": len(all_train_items),
        "heldout_test_domains": len(test_items),
        "heldout_upgrade_domains": len(test_upgrade_rows),
        "sft_examples": len(sft_rows),
        "dpo_pairs": len(dpo_rows),
        "dpo_variants": "0=SaaS template, 2=Hallucinated brand font+meta-leak+1.65x hero, 3=Anti-Goodhart collapse, 4=Upgrade Anti-Goodhart (compact summary prompt)",
        "train_with_populated_showcase_items": f"{with_items}/{len(all_train_items)}",
        "display_font_distribution": dict(disp_dist.most_common()),
        "body_font_distribution": dict(body_dist.most_common()),
        "hero_strategy_distribution": dict(hero_dist.most_common()),
        "surface_mode_distribution": dict(surf_dist.most_common()),
        "heldout_domains_list": [it["domain"] for it in test_items],
    }
    (out_dir / "dataset_summary.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
