#!/usr/bin/env python3
"""
Build clean, leak-free `design-intent/2.0` training datasets (SFT + Offline DPO)
and identical 21-domain held-out test set for `design-lora-02` (Qwen2.5-7B-Instruct).

Key improvements over `design-lora-01`:
  1. Preserves the EXACT same 86-train / 21-heldout domain split (seed=2026) for exact
     apples-to-apples ablation against v1 (3B).
  2. Maps scraped/obfuscated font families to a curated real open-source typeface allowlist
     (Gloock, Crimson Pro, Young Serif, Noto Serif Display, Big Shoulders, Work Sans,
     Space Grotesk, Syne, Geist Mono, DM Mono, JetBrains Mono) — zero hallucinated fonts,
     zero Latin-brief CJK font spillover, zero obfuscated Next.js font hashes.
  3. Includes explicit `brandName`, rich `items[]` (title, meta, description) on showcase
     sections, clean non-empty real `subcopy`, and capped `hero.heightScreens <= 0.95`.
  4. Prose-only `artDirection` (ZERO hex codes, ZERO "7.2x display contrast", ZERO
     "scroll choreography" diagnostic strings) — eliminates meta-copy leaks at the source!
"""

from __future__ import annotations

import glob
import json
import math
import os
import random
import re
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
OUT_DIR = Path(__file__).resolve().parent / "data"

# Reuse clean feature extractor & domain helpers from v1/verifier-05
sys.path.insert(0, str(ROOT / "experiments" / "verifier-05"))
sys.path.insert(0, str(ROOT / "experiments" / "design-lora-01"))
import extract_rich as E  # type: ignore
import build_dataset as V1  # type: ignore

CURATED_SERIF_DISPLAY = ["Gloock", "Noto Serif Display", "Young Serif", "Crimson Pro"]
CURATED_SANS_DISPLAY = ["Work Sans", "Space Grotesk", "Syne"]
CURATED_CONDENSED_DISPLAY = ["Big Shoulders"]
CURATED_MONO_DISPLAY = ["Geist Mono", "DM Mono", "JetBrains Mono"]

SYSTEM_PROMPT_V2 = (
    "You are a principal digital art director and web design architect. "
    "Given a brand/content brief, output ONE valid raw JSON object conforming strictly to "
    "`design-intent/1.0` (v2 enriched). Make bespoke, editorial-grade design decisions: "
    "choose real open-source typefaces from {Gloock, Crimson Pro, Young Serif, Noto Serif Display, "
    "Big Shoulders, Work Sans, Space Grotesk, Syne, Geist Mono, DM Mono, JetBrains Mono}, "
    "establish disciplined typographic scale contrast (>= 4x across 4-6 levels), keep hero height "
    "<= 0.95 screens so H1 sits cleanly above the fold, avoid uniform 3-column template grids, "
    "write concise prose artDirection (never hex codes or contrast metrics), preserve real user "
    "headlines and subcopy, and populate `items[]` on showcase sections. Output raw JSON only."
)

SYSTEM_UPGRADE_V2 = (
    "You are a principal digital art director upgrading a collapsed generic/template webpage "
    "blueprint into a distinctive, high-craft `design-intent/1.0` blueprint using structured "
    "craft-verifier critique. Preserve every real brand name, headline, and subcopy while decisively "
    "upgrading typography (real allowlisted typeface + >= 4x scale ratio), palette, above-the-fold "
    "hero hierarchy (heightScreens <= 0.95), asymmetric layout, showcase items[], and scroll kinetics. "
    "Output raw JSON only, no markdown fences."
)

SCHEMA_SUMMARY_V2 = (
    "Required keys: version ('design-intent/1.0'), brandName, archetype, artDirection (prose only, no hex/px), "
    "theme {surfaceMode, colors {ground, surface, ink, muted, accent}, typography {displayFamily, bodyFamily, "
    "scalePx[], scaleRatio, displayWeight, bodyWeight, displayTrackingEm}}, composition {scrollDepthScreens, "
    "heroStrategy, aboveFoldMediaRatio, antiUniformGrid, sectionGapPx, sections[{id, role, layout, "
    "heightScreens, surface, headlinePx, headline, subcopy, ctaLabel, items[{title, meta, description}], "
    "hasMedia, mediaStyle, cardCount, equalRowGrid, motion}]}, kinetics {paradigm, motionDensity, "
    "hasMidpagePin, parallaxLayers}."
)


def map_to_real_typeface_pair(raw_display: str, raw_body: str, archetype: str, domain: str) -> tuple[str, str]:
    """Deterministically map scraped/obfuscated site fonts to real curated editorial pairings."""
    low = f"{raw_display} {raw_body}".lower()
    h = sum(ord(c) for c in domain)

    if any(k in low for k in ("mono", "code", "courier", "console", "geist mono", "dm mono", "jetbrains", "plex mono")):
        d = CURATED_MONO_DISPLAY[h % len(CURATED_MONO_DISPLAY)]
        b = "DM Mono" if d != "DM Mono" else "Work Sans"
        return d, b

    if any(k in low for k in ("condensed", "narrow", "compressed", "druk", "founders", "anton", "bebas", "shoulders", "impact")):
        return "Big Shoulders", "Work Sans"

    if any(k in low for k in ("serif", "garamond", "playfair", "editorial", "canela", "portrait", "reckless", "didot", "bodoni", "caslon", "merriweather", "lora", "crimson", "gloock", "georgia", "times")):
        d = CURATED_SERIF_DISPLAY[h % len(CURATED_SERIF_DISPLAY)]
        b = "Crimson Pro" if archetype in ("luxury_brand", "editorial_studio") and (h % 2 == 0) else "Work Sans"
        return d, b

    # Intentional archetype-informed variety for geometric / neo-grotesk sites
    if archetype == "luxury_brand":
        return "Gloock", "Crimson Pro"
    if archetype == "interactive_story" and h % 3 == 0:
        return "Big Shoulders", "Work Sans"
    if archetype == "editorial_studio" and h % 3 == 0:
        return "Young Serif", "Work Sans"
    if archetype == "minimalist_saas" and h % 3 == 0:
        return "Geist Mono", "Work Sans"

    d = CURATED_SANS_DISPLAY[h % len(CURATED_SANS_DISPLAY)]
    b = "Work Sans"
    return d, b


def clean_prose(text: str, max_len: int = 190) -> str:
    s = re.sub(r"\s+", " ", str(text or "")).strip()
    s = re.sub(r"#[0-9a-fA-F]{6}", "", s).strip()
    if len(s) > max_len:
        # Cut cleanly at last sentence or word boundary (never mid-word!)
        cut = s[:max_len]
        for sep in (". ", "! ", "? "):
            idx = cut.rfind(sep)
            if idx >= 40:
                return cut[: idx + 1].strip()
        sp = cut.rfind(" ")
        return (cut[:sp].rstrip(",;:-") + ".") if sp >= 30 else cut
    return s


def extract_showcase_items(trace_path: str, fallback_topic: str) -> list[dict[str, str]]:
    """Extract 2-3 real project/card titles & snippets from trace elements for showcase items[]."""
    try:
        tr = json.load(open(trace_path, encoding="utf-8"))
        els = tr.get("elements") or []
    except Exception:
        return []

    seen: set[str] = set()
    items: list[dict[str, str]] = []
    for el in els:
        if el.get("hid"):
            continue
        role = el.get("role") or ""
        tag = (el.get("tag") or "").lower()
        txt = clean_prose(el.get("text") or "", 64)
        if not txt or len(txt) < 4 or len(txt.split()) > 8:
            continue
        if role not in ("heading", "card") and tag not in ("h2", "h3", "h4"):
            continue
        low = txt.lower()
        if low in seen or any(b in low for b in ("cookie", "privacy", "menu", "sign in", "log in", "subscribe", "copyright")):
            continue
        seen.add(low)
        items.append({
            "title": txt,
            "meta": f"0{len(items) + 1}",
            "description": "",
        })
        if len(items) >= 3:
            break

    # Attach short body snippets from non-heading text elements where available
    if items:
        descs: list[str] = []
        for el in els:
            if el.get("hid"):
                continue
            tag = (el.get("tag") or "").lower()
            txt = clean_prose(el.get("text") or "", 110)
            if tag == "p" and 28 <= len(txt) <= 120 and txt.lower() not in seen:
                descs.append(txt)
                seen.add(txt.lower())
            if len(descs) >= len(items):
                break
        for i, it in enumerate(items):
            if i < len(descs):
                it["description"] = descs[i]

    return items if len(items) >= 2 else []


def upgrade_record_to_v2(rec: dict) -> dict:
    """Upgrade a v1 extracted curated site record into clean, leak-free `design-intent/2.0`."""
    bp = json.loads(json.dumps(rec["blueprint"]))
    domain = rec["domain"]
    title = clean_prose(rec["title"] or domain.split(".")[0].title(), 48)
    archetype = bp["archetype"]
    typo = bp["theme"]["typography"]

    # 1) Brand name + real curated typeface pair
    bp["brandName"] = title
    disp_fam, body_fam = map_to_real_typeface_pair(
        typo.get("displayFamily", ""), typo.get("bodyFamily", ""), archetype, domain
    )
    typo["displayFamily"] = disp_fam
    typo["bodyFamily"] = body_fam

    # Enforce strong disciplined display scale (4-5 steps, >= 4.0x contrast)
    sc = sorted({round(float(x), 1) for x in (typo.get("scalePx") or [14, 16, 28, 64]) if 11 <= float(x) <= 132})
    if len(sc) < 4:
        sc = [13.0, 16.0, 28.0, 52.0, 88.0]
    elif len(sc) > 6:
        sc = [sc[0], sc[1], sc[len(sc) // 2], sc[-2], sc[-1]]
    if sc[-1] / max(sc[0], 1.0) < 4.0:
        sc[-1] = round(min(128.0, max(sc[-1], sc[0] * 4.5)), 1)
    typo["scalePx"] = sc
    typo["scaleRatio"] = round(sc[-1] / max(sc[0], 1.0), 2)

    # 2) Clean prose artDirection (ZERO hex codes, ZERO "7.2x display contrast", ZERO "scroll choreography"!)
    mode_desc = {
        "dark": "low-key dark tonal surfaces with restrained luminous contrast",
        "high_contrast": "alternating high-contrast editorial bands with decisive tonal inversions",
    }.get(bp["theme"].get("surfaceMode", "light"), "quiet light archival grounds with crisp dark typography")
    bp["artDirection"] = (
        f"Bespoke {archetype.replace('_', ' ')} identity for {title}, pairing {disp_fam} display headlines "
        f"with {body_fam} body copy over {mode_desc} and asymmetric editorial pacing."
    )

    # 3) Clean sections: cap hero height <= 0.95, clean headlines/subcopy, real items[] on showcase
    showcase_items = extract_showcase_items(rec["trace_path"], title)
    secs = bp["composition"]["sections"]
    bp["composition"]["scrollDepthScreens"] = round(min(7.5, max(3.6, float(bp["composition"].get("scrollDepthScreens", 4.5)))), 1)
    bp["composition"]["sectionGapPx"] = int(min(144, max(80, int(bp["composition"].get("sectionGapPx", 112)))))

    for i, sec in enumerate(secs):
        sec["headline"] = clean_prose(sec.get("headline") or title, 72)
        if re.fullmatch(r"Section \d+", sec["headline"], re.IGNORECASE):
            sec["headline"] = ["Selected Work", "Practice & Method", "Journal", "Contact"][i % 4]
        sec["subcopy"] = clean_prose(sec.get("subcopy") or "", 170)

        if i == 0 or sec.get("role") == "hero":
            sec["heightScreens"] = round(min(0.95, max(0.82, float(sec.get("heightScreens", 0.9)))), 2)
            sec["headlinePx"] = round(min(124.0, max(56.0, float(sc[-1]))), 1)
            sec["ctaLabel"] = "Explore Work" if len(secs) > 1 else "Learn More"
        elif sec.get("role") == "footer" or i == len(secs) - 1:
            sec["role"] = "footer"
            sec["heightScreens"] = 0.65
            sec["layout"] = "editorial_stack"
            sec["headlinePx"] = round(min(56.0, max(28.0, float(sc[-2]))), 1)
            sec["motion"] = "static"
        else:
            sec["heightScreens"] = round(min(1.15, max(0.75, float(sec.get("heightScreens", 0.9)))), 2)
            sec["headlinePx"] = round(min(68.0, max(28.0, float(sc[-2]))), 1)
            if sec.get("role") in ("showcase", "gallery") or sec.get("layout") == "staggered_bento":
                if showcase_items and not sec.get("items"):
                    sec["items"] = showcase_items
                    sec["cardCount"] = len(showcase_items)

    # 4) Rebuild zero-leakage brief preserving full clean subcopy (up to 160 chars, never cut mid-word)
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
        "with a real allowlisted typeface, hero above the fold, and zero generic template patterns.\n"
        f"Schema: {SCHEMA_SUMMARY_V2}"
    )

    return {
        "domain": domain,
        "url": rec["url"],
        "title": title,
        "brief": brief,
        "blueprint": bp,
    }


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    # Discover exact same candidate traces & 80/20 split (seed=2026) as v1 (107 domains)!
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
            items.append(upgrade_record_to_v2(rec))

    # Exact same seed=2026 split for apples-to-apples v1 vs v2 comparison!
    rng = random.Random(2026)
    shuffled = list(items)
    rng.shuffle(shuffled)
    n_test = max(18, int(round(len(shuffled) * 0.2)))
    test_items = sorted(shuffled[:n_test], key=lambda x: x["domain"])
    train_items = sorted(shuffled[n_test:], key=lambda x: x["domain"])

    sft_rows = []
    dpo_rows = []
    for it in train_items:
        target_json = json.dumps(it["blueprint"], ensure_ascii=False)
        # Task A: brief -> v2 curated blueprint
        sft_rows.append({
            "task": "brief_to_blueprint",
            "domain": it["domain"],
            "messages": [
                {"role": "system", "content": SYSTEM_PROMPT_V2},
                {"role": "user", "content": it["brief"]},
                {"role": "assistant", "content": target_json},
            ],
        })
        # Task B: upgrade collapsed generic blueprint -> v2 curated blueprint
        gen_bp = V1.make_generic_rejected(it["blueprint"], variant=0 if hash(it["domain"]) % 2 == 0 else 1)
        gen_bp["brandName"] = it["title"]
        critique_prompt = (
            f"{it['brief']}\n\n"
            f"CURRENT GENERIC BLUEPRINT (scored GENERIC by craft-verifier):\n"
            f"{json.dumps(gen_bp, ensure_ascii=False)}\n\n"
            f"CRAFT-VERIFIER CRITIQUE:\n"
            f"- custom_font_flag: Using generic system/template font ({gen_bp['theme']['typography']['displayFamily']}); switch to a real allowlisted display typeface.\n"
            f"- type_range & log_font_variety: Scale ratio ({gen_bp['theme']['typography']['scaleRatio']}x) is flat across {len(gen_bp['theme']['typography']['scalePx'])} messy sizes; condense to 4-6 disciplined levels (>= 4x contrast).\n"
            f"- equal_row_fraction: Repeated uniform 3-column card rows detected; break into asymmetric/editorial composition.\n"
            f"- log_fold_media & kinetics: Above-the-fold lacks visual anchor and scroll motion is static; establish hero visual hierarchy (heightScreens <= 0.95) and purposeful scroll choreography.\n\n"
            f"Emit the upgraded `design-intent/1.0` JSON blueprint only."
        )
        sft_rows.append({
            "task": "upgrade_generic",
            "domain": it["domain"],
            "messages": [
                {"role": "system", "content": SYSTEM_UPGRADE_V2},
                {"role": "user", "content": critique_prompt},
                {"role": "assistant", "content": target_json},
            ],
        })
        # Offline DPO pairs (2 generic variants + 1 "QA-broken" variant with hero dead-zone/meta-leak!)
        for v in (0, 1):
            rej = V1.make_generic_rejected(it["blueprint"], variant=v)
            rej["brandName"] = it["title"]
            dpo_rows.append({
                "domain": it["domain"],
                "variant": v,
                "prompt": [
                    {"role": "system", "content": SYSTEM_PROMPT_V2},
                    {"role": "user", "content": it["brief"]},
                ],
                "chosen": [{"role": "assistant", "content": target_json}],
                "rejected": [{"role": "assistant", "content": json.dumps(rej, ensure_ascii=False)}],
            })
        # Variant 2 (Anti-Goodhart hard negative!): hallucinated brand font + oversized hero dead zone + empty subcopy!
        hard_neg = json.loads(json.dumps(it["blueprint"]))
        hard_neg["theme"]["typography"]["displayFamily"] = f"{it['title'].split()[0]} Studio Mono"
        hard_neg["theme"]["typography"]["bodyFamily"] = f"{it['title'].split()[0]} Studio Mono"
        hard_neg["theme"]["typography"]["scalePx"] = [14.0, 16.0, 20.0, 28.0]
        hard_neg["theme"]["typography"]["scaleRatio"] = 2.0
        hard_neg["artDirection"] = (
            f"Editorial Studio in dark palette (#0a0a0a/#f5f5f5), anchoring {hard_neg['theme']['typography']['displayFamily']} "
            f"at 7.2x display contrast with minimal scroll choreography across {len(hard_neg['composition']['sections'])} sections."
        )
        for s in hard_neg["composition"]["sections"]:
            s["heightScreens"] = 1.65
            s["subcopy"] = ""
            s.pop("items", None)
        dpo_rows.append({
            "domain": it["domain"],
            "variant": 2,
            "prompt": [
                {"role": "system", "content": SYSTEM_PROMPT_V2},
                {"role": "user", "content": it["brief"]},
            ],
            "chosen": [{"role": "assistant", "content": target_json}],
            "rejected": [{"role": "assistant", "content": json.dumps(hard_neg, ensure_ascii=False)}],
        })

    test_rows = [
        {
            "domain": it["domain"],
            "url": it["url"],
            "title": it["title"],
            "system": SYSTEM_PROMPT_V2,
            "brief": it["brief"],
            "reference_blueprint": it["blueprint"],
        }
        for it in test_items
    ]

    for fname, rows in [("sft_train.jsonl", sft_rows), ("dpo_train.jsonl", dpo_rows), ("heldout_test.jsonl", test_rows)]:
        with (OUT_DIR / fname).open("w", encoding="utf-8") as f:
            for r in rows:
                f.write(json.dumps(r, ensure_ascii=False) + "\n")

    fonts_dist = Counter(it["blueprint"]["theme"]["typography"]["displayFamily"] for it in items)
    with_items = sum(
        1 for it in items if any(s.get("items") for s in it["blueprint"]["composition"]["sections"])
    )
    summary = {
        "schema": "design-intent/1.0 (v2 enriched)",
        "total_unique_curated_domains": len(items),
        "train_domains": len(train_items),
        "heldout_test_domains": len(test_items),
        "sft_examples": len(sft_rows),
        "dpo_pairs": len(dpo_rows),
        "dpo_variants": "0=SaaS House-UI, 1=Bootstrap Corporate, 2=Anti-Goodhart (hallucinated brand font + 1.65x hero dead-zone + meta-copy + empty subcopy)",
        "display_font_distribution": dict(fonts_dist.most_common()),
        "domains_with_showcase_items": with_items,
        "heldout_domains_list": [it["domain"] for it in test_items],
    }
    (OUT_DIR / "dataset_summary.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
