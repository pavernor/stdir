#!/usr/bin/env python3
"""
Design-Intent Generator CLI (`design-intent/1.0`).

Generates or upgrades high-craft web design blueprints from either:
  - A natural one-sentence `--prompt` (English or Bahasa Indonesia)
  - A structured brief (`--title`, `--category`, `--sections`, `--notes` or `--brief-file`)
  - An existing generic blueprint to upgrade (`--upgrade generic.json`)

Supported generation backends:
  1. OpenAI-compatible API (`--api-base`, `--api-model`, `--api-key` / `OPENAI_API_KEY` — works with
     OpenAI, OpenRouter, DeepSeek, Groq, Together, vLLM, Ollama, LM Studio, etc.)
  2. Remote PC-B LoRA HTTP server (`--remote http://100.94.221.7:8787`)
  3. Local QLoRA adapter (`--adapter models/design-intent-lora-v3/`)

Multi-variant Best-of-N workflow (`--variants K` / `--pool N`):
  - Samples N candidates at T=0.7, validates & repairs each one, then calls `scripts/rank-variants.ts`
    (Brief-Fit ranker + optional Playwright QA hard gate + `selectDiverseTopK`) to compile K
    genuinely distinct HTML + React 19/Tailwind v4 variants plus a side-by-side `gallery.html`.

Usage:
  npm run design:generate -- --prompt "Dark-mode Postgres platform called VoltDB with pricing and FAQ" \
      --api-base https://api.openai.com/v1 --api-model gpt-4o-mini \
      --variants 3 --compile-out out/voltdb --react

  npm run design:generate -- --title "Kuro Studio" --category "editorial studio" \
      --sections "Hero: Architecture of Light :: Shaping quiet buildings around daylight|Showcase: Selected Pavilions :: Concrete, timber, and glass studies|Footer: Zurich & Kyoto :: hello@kuro.studio" \
      --compile-out out/kuro-site --react --render
"""

from __future__ import annotations

import argparse
import concurrent.futures
import copy
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
_V3_ADAPTER = ROOT / "models" / "design-intent-lora-v3"
_V2_ADAPTER = ROOT / "models" / "design-intent-lora-v2"
DEFAULT_ADAPTER = (
    _V3_ADAPTER
    if (_V3_ADAPTER / "adapter_config.json").exists()
    else (_V2_ADAPTER if (_V2_ADAPTER / "adapter_config.json").exists() else (ROOT / "models" / "design-intent-lora-v1"))
)

HEX_RE = re.compile(r"^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$")
META_LEAK_RE = re.compile(
    r"#[0-9a-fA-F]{6}\s*/\s*#[0-9a-fA-F]{6}|\b\d+(?:\.\d+)?x\s+display\s+contrast\b"
    r"|\bscroll\s+choreography\b|\bdesign-intent/1\.0\b|\bin\s+(?:dark|light|high[_\s]contrast)\s+palette\b"
    r"|\banchoring\s+.+\s+at\s+\d",
    re.IGNORECASE,
)

# Real high-craft open-source / local editorial typefaces (v2 allowlist)
V2_ALLOWLIST_CANONICAL = {
    "gloock": "Gloock",
    "crimson pro": "Crimson Pro",
    "young serif": "Young Serif",
    "noto serif display": "Noto Serif Display",
    "big shoulders": "Big Shoulders",
    "work sans": "Work Sans",
    "space grotesk": "Space Grotesk",
    "syne": "Syne",
    "geist mono": "Geist Mono",
    "dm mono": "DM Mono",
    "jetbrains mono": "JetBrains Mono",
}

CURATED_FONT_ALLOWLIST = set(V2_ALLOWLIST_CANONICAL.keys()) | {
    "playfair display", "instrument serif", "aeonik", "futura", "futura pt",
    "suisse intl", "pp neue montreal", "neue haas grotesk", "clash display",
    "merriweather", "cormorant garamond",
}

GENERIC_EMAIL_TLDS = {"com", "net", "org", "io", "co", "ai", "dev", "app", "de", "uk", "jp", "ch", "fr", "id"}


def infer_brand_from_sections(sections: list[dict[str, Any]] | None) -> str:
    """Infer brand name ONLY from an explicit contact email domain (e.g. hello@kuro.studio -> 'Kuro Studio').
    NEVER falls back to the hero headline."""
    if not sections:
        return ""
    for sec in sections:
        if not isinstance(sec, dict):
            continue
        blob = f"{sec.get('subcopy', '')} {sec.get('headline', '')}"
        m = re.search(r"\b[\w.+-]+@([a-z0-9-]+)\.([a-z]{2,12})\b", blob, re.IGNORECASE)
        if m:
            stem = re.sub(r"[-_]+", " ", m.group(1)).strip()
            tld = m.group(2).lower()
            parts = [stem] if tld in GENERIC_EMAIL_TLDS else [stem, tld]
            return " ".join(w.capitalize() for w in " ".join(parts).split())
    return ""

SYSTEM_BRIEF = (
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
    "and preserve every brand name, headline, and subcopy completely. "
    "When the outline includes business sections, set `layout` to match the role ('pricing', 'faq', "
    "'metrics_strip', 'cta_banner') and always populate concrete domain-specific `items[]`: "
    "for pricing emit 3 tiers (title with '(Popular)' on the recommended tier, meta as price like '$0/mo' or '$49/mo', "
    "description of inclusions); for faq emit 3 real questions (title ending in '?') and clear 1-sentence answers (description); "
    "for metrics_strip emit 3-4 KPI items (title figure, meta label, description). "
    "Write concise authentic hero subcopy and a specific domain CTA (never generic 'Explore Work'). "
    "Output raw JSON only."
)

SYSTEM_CONTENT_FILL = (
    "You are a senior product copywriter and web architect. "
    "Return ONE valid raw JSON object containing ONLY the requested copy fields for the given brand and prompt. "
    "Every item must be concrete, authentic, domain-specific, and free of placeholders ('Lorem', 'Feature 1', 'TBD') "
    "or design metadata (no hex codes or px sizes). Output raw JSON only, no markdown fences."
)

BUSINESS_ROLES = {"pricing", "plans", "faq", "metrics_strip", "cta_banner"}
GENERIC_CTA_RE = re.compile(
    r"^(?:explore(?:\s+\w+)?|learn\s+more|view\s+(?:work|more|all)|get\s+started(?:\s+today)?|read\s+more|contact\s+us|find\s+out\s+more)$",
    re.IGNORECASE,
)
PLACEHOLDER_COPY_RE = re.compile(r"\b(?:lorem\s+ipsum|feature\s+\d+|plan\s+\d+|question\s+\d+|tbd|coming\s+soon)\b", re.IGNORECASE)
SFT_BOILERPLATE_RE = re.compile(
    r"measured\s+system\s+design\s+balancing\s+structural\s+hierarchy"
    r"|spatial\s+and\s+typographic\s+architecture\s+developed\s+in\s+close\s+collaboration"
    r"|selected\s+commission\s+exploring\s+craft,\s+proportion,\s+and\s+material\s+restraint"
    r"|tactile\s+material\s+and\s+interaction\s+research\s+grounded\s+in\s+disciplined\s+proportion"
    r"|\b(?:monograph\s+i|archive\s+edition|archive\s+issue|field\s+specimen)\b",
    re.IGNORECASE,
)
CURRENCY_PRICE_RE = re.compile(r"(?:[$€£¥]|Rp\.?\s?|IDR\s?)\s?\d[\d.,]*|\d[\d.,]*\s?(?:rb|ribu|jt|juta)\b|\b(?:free|gratis|custom)\b", re.IGNORECASE)
INDONESIAN_WORD_RE = re.compile(
    r"\b(?:yang|dan|untuk|dengan|dari|kami|anda|usaha|toko|kedai|klinik|arsitektur|kopi|kuliner|"
    r"layanan|harga|paket|biaya|pertanyaan|tanya|tentang|hubungi|buatkan|buat|tampilkan|bernama|"
    r"tema|gelap|terang|situs|halaman|tulis|sini|karya|koleksi|roastery\s+di|di\s+[a-z]+)\b",
    re.IGNORECASE,
)
ENGLISH_PROSE_RE = re.compile(
    r"\b(?:the|with|across|designed|delivering|built|selected\s+work|get\s+in\s+touch|approach\s*&\s*craft|"
    r"frequently\s+asked|core\s+capabilities|featured\s+collection|featured\s+stories)\b",
    re.IGNORECASE,
)
PLACEHOLDER_PROMPT_RE = re.compile(
    r"^\s*(?:tulis\s+ide\s+website\s+anda(?:\s+di\s+sini)?|write\s+your\s+website\s+idea(?:\s+here)?|your\s+prompt\s+here)\s*[.!]?\s*$",
    re.IGNORECASE,
)

# HTTP-200-verified curated Unsplash photo IDs per visual domain (downloaded locally into ./assets/)
CURATED_UNSPLASH_POOLS: dict[str, list[str]] = {
    "coffee_culinary": [
        "1495474472287-4d71bcdd2085",
        "1509042239860-f550ce710b93",
        "1442512595331-e89e73853f31",
        "1514432324607-a09d9b4aefdd",
    ],
    "architecture": [
        "1600585154340-be6161a56a0c",
        "1600607687939-ce8a6c25118c",
        "1513694203232-719a280e022f",
        "1487958449943-2429e8be8625",
        "1503387762-592deb58ef4e",
    ],
    "commerce": [
        "1523275335684-37898b6baf30",
        "1441986300917-64674bd600d8",
        "1511556820780-d912e42b4980",
        "1505740420928-5e560c06d30e",
    ],
    "editorial": [
        "1457369804613-52c61a468e7d",
        "1507842217343-583bb7270b66",
        "1499750310107-5fef28a66643",
        "1519681393784-d120267933ba",
    ],
    "agency": [
        "1558655146-d09347e92766",
        "1561070791-2526d30994b5",
        "1542744173-8e7e53415bb0",
        "1497366216548-37526070297c",
    ],
    "developer": [
        "1555066931-4365d14bab8c",
        "1518770660439-4636190af475",
        "1526374965328-7f61d4dc18c5",
        "1558494949-ef010cbdcc31",
    ],
}


def detect_prompt_language(text: str) -> str:
    """Return 'id' when the user prompt contains clear Bahasa Indonesia markers, else 'en'."""
    hits = INDONESIAN_WORD_RE.findall(str(text or ""))
    return "id" if len(hits) >= 2 else "en"

SYSTEM_UPGRADE = (
    "You are a principal digital art director upgrading a collapsed generic/template webpage "
    "blueprint into a distinctive, high-craft `design-intent/1.0` blueprint using structured "
    "craft-verifier critique. Preserve the real brand identity (never copy hero headline into "
    "brandName), every headline, and every subcopy while decisively upgrading typography "
    "(real allowlisted displayFamily AND bodyFamily, disciplined 4.5x-7.5x scale contrast), "
    "brief-appropriate palette, above-the-fold hero hierarchy (monumental_type_stage, "
    "asymmetric_split, or full_bleed_overlay; heightScreens <= 0.95), asymmetric showcase with "
    "populated items[], and scroll kinetics. Output raw JSON only, no markdown fences."
)

SCHEMA_HINT = (
    "Schema: Required keys: version ('design-intent/1.0'), brandName, archetype, artDirection (prose only, no hex/px), "
    "theme {surfaceMode, colors {ground, surface, ink, muted, accent}, typography {displayFamily, bodyFamily, "
    "scalePx[], scaleRatio, displayWeight, bodyWeight, displayTrackingEm}}, composition {scrollDepthScreens, "
    "heroStrategy ('monumental_type_stage'|'asymmetric_split'|'full_bleed_overlay'), aboveFoldMediaRatio, "
    "antiUniformGrid, sectionGapPx, sections[{id, role, layout ('asymmetric_split'|'monumental_type_stage'|"
    "'full_bleed_overlay'|'editorial_index'|'staggered_bento'|'sticky_narrative'|'editorial_stack'|"
    "'pricing'|'faq'|'metrics_strip'|'cta_banner'), "
    "heightScreens, surface, headlinePx, headline, subcopy, ctaLabel, items[{title, meta, description}], "
    "hasMedia, mediaStyle, cardCount, equalRowGrid, motion}]}, kinetics {paradigm, motionDensity, "
    "hasMidpagePin, parallaxLayers}."
)


_BRAND_CALLOUT_RE = re.compile(
    r"""\b(?i:called|named|bernama|brand(?:ed)?(?:\s+as)?)\s+(?:["'“‘]([^"'”’]{2,48})["'”’]|([A-Z0-9][\w&'.-]*(?:\s+(?!(?i:with|for|that|which|featuring|offering|showcasing|focused|built|in|on|at|from|and|or|dengan|yang|untuk|di|dari|tampilkan|bertema|tema|mode|tipografi)\b)[A-Z0-9][\w&'.-]*){0,3}))"""
)
_QUOTED_NAME_RE = re.compile(r"""["'“‘]([A-Z0-9][^"'”’]{1,42})["'”’]""")

_CATEGORY_RULES: list[tuple[re.Pattern[str], str]] = [
    (
        re.compile(
            r"\b(?:postgres|database|sql|api|sdk|cli|saas|cloud|devops|developer|dev\s+platform|ai\s+platform|analytics|infra(?:structure)?|edge\s+compute|platform\s+developer|aplikasi\s+saas)\b",
            re.IGNORECASE,
        ),
        "developer platform",
    ),
    (
        re.compile(
            r"\b(?:shop|store|storefront|e-?commerce|merch|apparel|fashion|sneakers?|ceramic|coffee\s+dripper|roastery|goods|boutique|toko|katalog|jualan|produk\s+fisik|lookbook)\b",
            re.IGNORECASE,
        ),
        "commerce storefront",
    ),
    (
        re.compile(
            r"\b(?:magazine|journal|publication|essay|newspaper|cinema\s+review|majalah|jurnal|media\s+editorial|publikasi)\b",
            re.IGNORECASE,
        ),
        "editorial magazine",
    ),
    (
        re.compile(
            r"\b(?:agency|agensi|campaign|kampanye|brutalist|neo-?brutalist|branding\s+studio|creative\s+direction|design\s+agency|studio\s+kreatif)\b",
            re.IGNORECASE,
        ),
        "creative agency",
    ),
    (
        re.compile(
            r"\b(?:architecture|architect|arsitektur|arsitek|atelier|interior|furniture|monograph|gallery|galeri|portfolio|portofolio|photography|fotografi|studio)\b",
            re.IGNORECASE,
        ),
        "editorial studio",
    ),
]


def parse_natural_prompt(
    prompt_text: str,
    title_override: str | None = None,
    category_override: str | None = None,
    sections_raw: str = "",
    notes: str = "",
) -> tuple[str, str, list[dict[str, str]], str]:
    """
    Convert a natural one-sentence user prompt (English or Bahasa Indonesia) into a structured
    (brand_title, category, outline, combined_notes) tuple aligned with `build_brief_prompt()`.
    Preserves the verbatim prompt in Creative Direction Notes so both the LLM and `explicitPreferences()`
    in `brief-fit.ts` honor explicit user wishes (dark/light mode, serif/sans, brutalist, pricing, FAQ, etc.).
    """
    text = re.sub(r"\s+", " ", str(prompt_text or "")).strip()

    # 1) Brand / Title
    brand_title = (title_override or "").strip()
    if not brand_title:
        m = _BRAND_CALLOUT_RE.search(text)
        if m:
            brand_title = (m.group(1) or m.group(2) or "").strip(" ,.;:-")
    if not brand_title:
        qm = _QUOTED_NAME_RE.search(text)
        if qm:
            brand_title = qm.group(1).strip()
    if not brand_title:
        # Fallback: short title-cased phrase excluding common prompt boilerplate
        stripped = re.sub(
            r"\b(?:create|build|design|make|generate|buatkan|buat|landing\s+page|website|web\s+page|site|a|an|the|for|untuk|tentang)\b",
            " ",
            text,
            flags=re.IGNORECASE,
        )
        words = [w.strip(",.;:-") for w in stripped.split() if len(w.strip(",.;:-")) >= 2]
        brand_title = " ".join(w.capitalize() for w in words[:3]) or "Atelier Nord"

    # 2) Category
    category = (category_override or "").strip()
    if not category:
        category = "editorial studio"
        for pat, cat in _CATEGORY_RULES:
            if pat.search(text):
                category = cat
                break

    # 3) Section Outline (use explicit --sections if provided, else infer clean roles in matching language!)
    lang = detect_prompt_language(text)
    if sections_raw.strip():
        outline = parse_sections_arg(sections_raw, brand_title)
    else:
        is_id = lang == "id"
        outline = [{"role": "hero", "headline": brand_title, "subcopy": ""}]
        if re.search(r"\b(?:metrics?|stats?|numbers?|benchmarks?|statistik|angka|pencapaian)\b", text, re.IGNORECASE):
            outline.append({"role": "metrics_strip", "headline": "Capaian Utama" if is_id else "Key Metrics", "subcopy": ""})
        if category == "developer platform":
            outline.append({"role": "showcase", "headline": "Kemampuan Inti" if is_id else "Core Capabilities", "subcopy": ""})
        elif category == "commerce storefront":
            outline.append({"role": "showcase", "headline": "Koleksi Unggulan" if is_id else "Featured Collection", "subcopy": ""})
        elif category == "editorial magazine":
            outline.append({"role": "showcase", "headline": "Sorotan Utama" if is_id else "Featured Stories", "subcopy": ""})
        else:
            outline.append({"role": "showcase", "headline": "Karya Pilihan" if is_id else "Selected Work", "subcopy": ""})

        has_pricing = bool(re.search(r"\b(?:pricing|plans?|tiers?|subscriptions?|harga|paket|biaya|langganan)\b", text, re.IGNORECASE))
        has_faq = bool(re.search(r"\b(?:faq|questions?|q&a|pertanyaan|tanya\s*jawab)\b", text, re.IGNORECASE))
        has_cta = bool(re.search(r"\b(?:cta|waitlist|demo|consultation|book\s+a|daftar|konsultasi|reservasi)\b", text, re.IGNORECASE))

        if has_pricing:
            outline.append({"role": "pricing", "headline": "Paket & Harga" if is_id else "Pricing", "subcopy": ""})
        if has_faq:
            outline.append({"role": "faq", "headline": "Pertanyaan Umum" if is_id else "Frequently Asked Questions", "subcopy": ""})
        if has_cta:
            outline.append({"role": "cta_banner", "headline": "Mulai Sekarang" if is_id else "Get Started", "subcopy": ""})
        if not (has_pricing or has_faq or has_cta):
            outline.append({"role": "editorial", "headline": "Pendekatan & Kualitas" if is_id else "Approach & Craft", "subcopy": ""})
        outline.append({"role": "footer", "headline": "Hubungi Kami" if is_id else "Contact", "subcopy": ""})

    # 4) Combine verbatim natural prompt + explicit --notes
    combined_notes = text
    if notes.strip():
        combined_notes = f"{text}\nAdditional Notes: {notes.strip()}"
    return brand_title, category, outline, combined_notes


def parse_sections_arg(sections_raw: str, title: str) -> list[dict[str, str]]:
    """Parse 'Role: Headline :: Optional Subcopy | ...' into structured outline records."""
    parsed: list[dict[str, str]] = []
    for part in [p.strip() for p in sections_raw.split("|") if p.strip()]:
        subcopy = ""
        if "::" in part:
            head_part, subcopy = part.split("::", 1)
            head_part, subcopy = head_part.strip(), subcopy.strip()
        else:
            head_part = part
        if ":" in head_part:
            role, headline = head_part.split(":", 1)
            parsed.append({"role": role.strip().lower(), "headline": headline.strip(), "subcopy": subcopy})
        else:
            parsed.append({"role": "section", "headline": head_part.strip(), "subcopy": subcopy})
    if not parsed:
        parsed = [
            {"role": "hero", "headline": title, "subcopy": ""},
            {"role": "showcase", "headline": "Selected Work", "subcopy": ""},
            {"role": "editorial", "headline": "Practice & Philosophy", "subcopy": ""},
            {"role": "footer", "headline": "Contact", "subcopy": ""},
        ]
    return parsed


_OUTLINE_ROLE_HINTS: dict[str, str] = {
    "pricing": '[layout="pricing"; populate items[] with 3 tiers: title, meta="$price/mo", description]',
    "plans": '[layout="pricing"; populate items[] with 3 tiers: title, meta="$price/mo", description]',
    "faq": '[layout="faq"; populate items[] with 3 real Q&As: title="Question?", description="1-sentence answer."]',
    "metrics_strip": '[layout="metrics_strip"; populate items[] with 3-4 KPIs: title="figure", meta="label", description]',
    "cta_banner": '[layout="cta_banner"; include domain-specific ctaLabel and concise subcopy]',
}


def build_brief_prompt(title: str, category: str, outline: list[dict[str, str]], notes: str = "") -> str:
    sec_lines = []
    biz_roles_present: set[str] = set()
    for item in outline:
        role = item["role"]
        sub_hint = f" ({item['subcopy'][:240]})" if item.get("subcopy") else ""
        role_hint = ""
        if role in _OUTLINE_ROLE_HINTS:
            biz_roles_present.add("pricing" if role == "plans" else role)
            if not sub_hint:
                role_hint = f" {_OUTLINE_ROLE_HINTS[role]}"
        sec_lines.append(f'  - {role}: "{item["headline"]}"{sub_hint}{role_hint}')
    extra = f"\nCreative Direction Notes: {notes}" if notes else ""
    is_id = detect_prompt_language(
        f"{title} {notes} " + " ".join(f"{it.get('headline', '')} {it.get('subcopy', '')}" for it in outline)
    ) == "id"
    biz_examples: list[str] = []
    if "pricing" in biz_roles_present:
        if is_id:
            biz_examples.append(
                '  pricing section: {"role":"pricing","layout":"pricing","items":['
                '{"title":"Paket Dasar","meta":"Rp 15 Juta","description":"..."},'
                '{"title":"Paket Lengkap (Populer)","meta":"Rp 45 Juta","description":"..."},'
                '{"title":"Paket Khusus","meta":"Rp 120 Juta","description":"..."}]}'
            )
        else:
            biz_examples.append(
                '  pricing section: {"role":"pricing","layout":"pricing","items":['
                '{"title":"Starter","meta":"$0/mo","description":"..."},'
                '{"title":"Pro (Popular)","meta":"$49/mo","description":"..."},'
                '{"title":"Enterprise","meta":"$249/mo","description":"..."}]}'
            )
    if "faq" in biz_roles_present:
        if is_id:
            biz_examples.append(
                '  faq section: {"role":"faq","layout":"faq","items":['
                '{"title":"Pertanyaan spesifik pelanggan?","description":"Jawaban konkret satu kalimat dalam Bahasa Indonesia."}]}'
            )
        else:
            biz_examples.append(
                '  faq section: {"role":"faq","layout":"faq","items":['
                '{"title":"Specific question?","description":"Clear one-sentence answer."}]}'
            )
    if "metrics_strip" in biz_roles_present:
        biz_examples.append(
            '  metrics_strip section: {"role":"metrics_strip","layout":"metrics_strip","items":['
            '{"title":"99.99%","meta":"Uptime","description":"Measured across production clusters."}]}'
        )
    biz_block = (
        "\nRequired Business Section Shapes (use real brand-specific copy, never empty items[]):\n" + "\n".join(biz_examples)
        if biz_examples
        else ""
    )
    lang_note = (
        "\nLanguage Requirement: Write ALL visible copy (headlines, subcopy, CTA, items[]) 100% in natural Bahasa Indonesia (use Rupiah 'Rp' for prices, never USD '$')."
        if is_id
        else ""
    )
    return (
        f"Brand / Page Title: {title}\n"
        f"Category: {category}\n"
        f"Content Outline ({len(sec_lines)} sections):\n"
        + "\n".join(sec_lines)
        + extra
        + lang_note
        + "\nDesign Goal: Create a memorable, bespoke web design blueprint (`design-intent/1.0`) "
        "for this brand that avoids generic SaaS/Bootstrap templates.\n"
        + SCHEMA_HINT
        + biz_block
    )


def extract_json(text: str) -> dict[str, Any]:
    s = text.strip()
    if "```" in s:
        for chunk in s.split("```"):
            c = chunk.strip()
            if c.startswith("json"):
                c = c[4:].strip()
            if c.startswith("{"):
                s = c
                break
    start = s.find("{")
    end = s.rfind("}")
    if start < 0 or end <= start:
        raise ValueError("Model output did not contain a valid JSON object")
    blob = s[start : end + 1]
    try:
        return json.loads(blob)
    except json.JSONDecodeError:
        cleaned = re.sub(r",(\s*[}\]])", r"\1", blob)
        return json.loads(cleaned)


def is_meta_copy_leak(text: str) -> bool:
    return bool(META_LEAK_RE.search(str(text or "").strip()))


def summarize_generic_blueprint(generic_bp: dict[str, Any]) -> str:
    """Compact ~115-token diagnostic summary of a generic blueprint (exact parity with v3.1 training!)."""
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


def sanitize_font_family(family: str, brand_title: str, role: str, brief_text: str) -> str:
    """Prevent hallucinated brand-named fonts, URL-encoded '+' names, suffix hallucinations, and CJK spillover."""
    fam = str(family or "").split(",")[0].strip().strip("'\"").replace("+", " ")
    fam = re.sub(r"\s+", " ", fam).strip()
    low = fam.lower()
    brand_tokens = [tok for tok in re.findall(r"[a-z0-9]{3,}", brand_title.lower())]
    has_cjk_brief = bool(re.search(r"[\u3040-\u30ff\u4e00-\u9fff]", brief_text))

    # Guard 1: CJK font spillover on purely Latin-script briefs
    if not has_cjk_brief and any(k in low for k in ("noto sans jp", "noto serif jp", "zen maru", "hiragino", "yu gothic")):
        return "Gloock" if role == "display" else "Work Sans"

    # Guard 2: Hallucinated brand-named font (e.g., "Kuro Studio Mono")
    if brand_tokens and any(bt in low for bt in brand_tokens):
        if "mono" in low:
            return "Geist Mono" if role == "display" else "DM Mono"
        if "serif" in low:
            return "Gloock" if role == "display" else "Crimson Pro"
        if "condensed" in low:
            return "Big Shoulders"
        return "Work Sans"

    # Guard 3: Hallucinated variant suffix on an allowlisted font (e.g. "Work Sans Pro" -> "Work Sans")
    if low not in CURATED_FONT_ALLOWLIST:
        for base_key, canonical in V2_ALLOWLIST_CANONICAL.items():
            if low.startswith(base_key + " "):
                return canonical

    # Guard 4: Empty or invalid hex-as-font hallucination
    if not fam or fam.startswith("#"):
        return "Gloock" if role == "display" else "Work Sans"

    return fam


def validate_blueprint_dict(bp: Any) -> list[str]:
    """Strict Python mirror of TypeScript `validateBlueprint()`."""
    errors: list[str] = []
    if not isinstance(bp, dict):
        return ["root must be an object"]
    if bp.get("version") != "design-intent/1.0":
        errors.append(f"version must be 'design-intent/1.0' (got {bp.get('version')!r})")
    if not isinstance(bp.get("archetype"), str) or not bp["archetype"].strip():
        errors.append("missing archetype")
    if not isinstance(bp.get("artDirection"), str) or not bp["artDirection"].strip():
        errors.append("missing artDirection")

    theme = bp.get("theme")
    colors = theme.get("colors") if isinstance(theme, dict) else None
    typo = theme.get("typography") if isinstance(theme, dict) else None
    if not isinstance(colors, dict) or not HEX_RE.match(str(colors.get("ground", ""))) or not HEX_RE.match(str(colors.get("ink", ""))):
        errors.append("theme.colors.ground and theme.colors.ink must be valid hex colors")
    if not isinstance(typo, dict) or not isinstance(typo.get("displayFamily"), str) or not isinstance(typo.get("scalePx"), list) or len(typo["scalePx"]) < 2:
        errors.append("theme.typography requires displayFamily and scalePx[] (>=2 items)")

    comp = bp.get("composition")
    sections = comp.get("sections") if isinstance(comp, dict) else None
    if not isinstance(comp, dict) or not isinstance(sections, list) or len(sections) < 2:
        errors.append("composition.sections must contain >= 2 sections")
    else:
        leaked = [i for i, s in enumerate(sections) if isinstance(s, dict) and is_meta_copy_leak(str(s.get("headline", "")))]
        if leaked:
            errors.append(f"section headline contains leaked internal artDirection metadata at indices {leaked}")

    kin = bp.get("kinetics")
    if not isinstance(kin, dict) or not isinstance(kin.get("paradigm"), str) or not kin["paradigm"].strip():
        errors.append("missing kinetics.paradigm")

    return errors


def repair_and_ground_blueprint(
    raw_bp: dict[str, Any],
    brand_title: str,
    outline: list[dict[str, str]],
    brief_text: str,
    source_sections: list[dict[str, Any]] | None = None,
) -> tuple[dict[str, Any], list[str]]:
    """
    Ground model output in the user's real brand/section copy and fix structural defects
    (missing kinetics, artDirection headline leaks, hallucinated brand fonts, oversized hero heights)
    while preserving all genuine LoRA design choices (palette, scale, layout, motion).
    """
    bp = copy.deepcopy(raw_bp)
    notes: list[str] = []

    if brand_title and not bp.get("brandName"):
        bp["brandName"] = brand_title
        notes.append(f"filled missing brandName -> '{brand_title}'")

    # Ensure kinetics block exists (fixes 3B truncation/omission on --upgrade)
    if not isinstance(bp.get("kinetics"), dict) or not bp["kinetics"].get("paradigm"):
        secs = (bp.get("composition") or {}).get("sections") or []
        has_pin = any(isinstance(s, dict) and s.get("motion") == "sticky_pin" for s in secs)
        moving = sum(1 for s in secs if isinstance(s, dict) and s.get("motion", "static") != "static")
        bp["kinetics"] = {
            "paradigm": "dom",
            "motionDensity": "expressive" if moving >= 3 else ("subtle" if moving >= 1 else "minimal"),
            "hasMidpagePin": has_pin,
            "parallaxLayers": min(3, moving),
        }
        notes.append("repaired missing kinetics block from section motion specs")

    # Sanitize hallucinated brand fonts & Latin-brief CJK spillover
    typo = (bp.get("theme") or {}).get("typography")
    if isinstance(typo, dict):
        orig_d = str(typo.get("displayFamily", ""))
        orig_b = str(typo.get("bodyFamily", orig_d))
        new_d = sanitize_font_family(orig_d, brand_title, "display", brief_text)
        new_b = sanitize_font_family(orig_b, brand_title, "body", brief_text)
        if new_d != orig_d:
            typo["displayFamily"] = new_d
            notes.append(f"sanitized displayFamily '{orig_d}' -> '{new_d}'")
        if new_b != orig_b:
            typo["bodyFamily"] = new_b
            notes.append(f"sanitized bodyFamily '{orig_b}' -> '{new_b}'")

    # Ground section headlines & subcopy in user brief / source sections; strip leaked artDirection
    comp = bp.get("composition")
    if isinstance(comp, dict) and isinstance(comp.get("sections"), list):
        secs = comp["sections"]
        # If model collapsed every section headline to artDirection or emitted wrong count, align cleanly
        for i, sec in enumerate(secs):
            if not isinstance(sec, dict):
                continue
            src = source_sections[i] if (source_sections and i < len(source_sections)) else None
            out_ref = outline[i] if i < len(outline) else None

            head = str(sec.get("headline", "")).strip()
            if not head or is_meta_copy_leak(head):
                fallback_head = (src.get("headline") if src else None) or (out_ref.get("headline") if out_ref else None) or brand_title
                sec["headline"] = fallback_head
                notes.append(f"restored section[{i}].headline from brief (blocked artDirection leak)")

            sub = str(sec.get("subcopy", "")).strip()
            real_sub = (src.get("subcopy") if src else None) or (out_ref.get("subcopy") if out_ref else None) or ""
            if is_meta_copy_leak(sub):
                sec["subcopy"] = ""
                sub = ""
                notes.append(f"stripped meta-copy leak from section[{i}].subcopy")
            if real_sub and not is_meta_copy_leak(real_sub):
                # Restore user's complete verbatim subcopy if model omitted or truncated it mid-sentence
                ends_dangling = bool(re.search(r"\b(?:and|or|of|to|in|on|with|for|the|a|an)$", sub, re.IGNORECASE))
                if not sub or ends_dangling or (len(real_sub) > len(sub) + 12):
                    sec["subcopy"] = real_sub
                    notes.append(f"restored section[{i}].subcopy from brief")

            # Normalize layout when section role explicitly requests a business section
            sec_role = str(sec.get("role", "")).strip().lower()
            if sec_role in BUSINESS_ROLES:
                canon_layout = "pricing" if sec_role == "plans" else sec_role
                if sec.get("layout") != canon_layout:
                    sec["layout"] = canon_layout
                    notes.append(f"normalized section[{i}].layout -> '{canon_layout}'")

            # Cap unrealistic hero heightScreens (> 1.0) so H1 never drops below the fold
            if i == 0 or sec.get("role") == "hero":
                orig_h = float(sec.get("heightScreens", 1.0) or 1.0)
                if orig_h > 1.0:
                    sec["heightScreens"] = 0.95
                    notes.append(f"capped hero heightScreens {orig_h} -> 0.95")

        # If model dropped source sections or added duplicate leaked sections on --upgrade, trim excess duplicates
        if source_sections and len(secs) > len(source_sections):
            leaked_extra = all(is_meta_copy_leak(str(s.get("headline", ""))) or s.get("headline") == brand_title for s in secs[len(source_sections):])
            if leaked_extra:
                comp["sections"] = secs[: len(source_sections)]
                notes.append(f"trimmed {len(secs) - len(source_sections)} duplicate leaked section(s)")

    return bp, notes


def load_model(adapter_dir: Path, base_model_override: str | None, device_pref: str, load_4bit: bool | None):
    import importlib.util
    try:
        import torch
        from peft import PeftModel
        from transformers import AutoModelForCausalLM, AutoTokenizer
    except ModuleNotFoundError as exc:
        raise FatalBackendError(
            f"Local LoRA mode requires Python package '{exc.name}', which is not installed in {sys.executable}.\n"
            "  Choose one of:\n"
            "    1) Use an OpenAI-compatible API: --api-base <url> --api-model <model> --api-key <key>\n"
            "    2) Use a remote LoRA server:     --remote http://<host>:8787\n"
            "    3) Install local LoRA deps:      pip install torch transformers peft accelerate bitsandbytes"
        ) from exc

    cfg_path = adapter_dir / "adapter_config.json"
    if not cfg_path.exists():
        raise FileNotFoundError(
            f"LoRA adapter not found at {adapter_dir}. Train or download it first."
        )
    adapter_cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
    base_id = base_model_override or adapter_cfg.get("base_model_name_or_path")
    if not base_id:
        raise ValueError("Could not determine base_model_name_or_path from adapter_config.json")

    use_cuda = (device_pref == "cuda" and torch.cuda.is_available()) or (device_pref == "auto" and torch.cuda.is_available())
    has_bnb = importlib.util.find_spec("bitsandbytes") is not None
    # Auto-enable 4-bit NF4 when bitsandbytes is installed (both CUDA and low-RAM CPU!) unless --no-4bit
    want_4bit = has_bnb if load_4bit is None else bool(load_4bit)

    tokenizer = AutoTokenizer.from_pretrained(str(adapter_dir))
    if tokenizer.pad_token is None:
        tokenizer.pad_token = tokenizer.eos_token

    if want_4bit and has_bnb:
        from transformers import BitsAndBytesConfig

        compute_dtype = (
            torch.bfloat16
            if (use_cuda and torch.cuda.get_device_properties(0).major >= 8)
            else (torch.float16 if use_cuda else torch.float32)
        )
        bnb = BitsAndBytesConfig(
            load_in_4bit=True,
            bnb_4bit_quant_type="nf4",
            bnb_4bit_use_double_quant=True,
            bnb_4bit_compute_dtype=compute_dtype,
        )
        base = AutoModelForCausalLM.from_pretrained(
            base_id,
            quantization_config=bnb,
            device_map="auto" if use_cuda else "cpu",
        )
    elif use_cuda:
        base = AutoModelForCausalLM.from_pretrained(base_id, dtype=torch.float16, device_map="auto")
    else:
        base = AutoModelForCausalLM.from_pretrained(base_id, dtype=torch.float32, device_map="cpu")

    model = PeftModel.from_pretrained(base, str(adapter_dir))
    model.eval()
    return model, tokenizer


def generate_once(model, tokenizer, system: str, user_prompt: str, max_new_tokens: int, temperature: float) -> str:
    import torch

    msgs = [{"role": "system", "content": system}, {"role": "user", "content": user_prompt}]
    prompt_text = tokenizer.apply_chat_template(msgs, tokenize=False, add_generation_prompt=True)
    enc = tokenizer(prompt_text, return_tensors="pt").to(model.device)

    gen_kwargs: dict[str, Any] = {
        "max_new_tokens": max_new_tokens,
        "pad_token_id": tokenizer.pad_token_id,
        "eos_token_id": tokenizer.eos_token_id,
    }
    if temperature > 0:
        gen_kwargs.update({"do_sample": True, "temperature": temperature, "top_p": 0.9})
    else:
        gen_kwargs["do_sample"] = False
        if hasattr(model, "generation_config") and model.generation_config is not None:
            model.generation_config.temperature = None
            model.generation_config.top_p = None
            model.generation_config.top_k = None

    with torch.inference_mode():
        out = model.generate(**enc, **gen_kwargs)
    return tokenizer.decode(out[0, enc["input_ids"].shape[1] :], skip_special_tokens=True).strip()


def _clean_item_text(value: Any, reject_sft_boilerplate: bool = False) -> str:
    s = re.sub(r"\s+", " ", str(value or "")).strip()
    if not s or is_meta_copy_leak(s) or PLACEHOLDER_COPY_RE.search(s):
        return ""
    if reject_sft_boilerplate and SFT_BOILERPLATE_RE.search(s):
        return ""
    return s


def _looks_english_mismatch(text: str) -> bool:
    t = str(text or "").strip()
    if not t:
        return False
    return bool(ENGLISH_PROSE_RE.search(t)) and not bool(INDONESIAN_WORD_RE.search(t))


def _valid_business_items(kind: str, items: Any) -> list[dict[str, str]]:
    if not isinstance(items, list):
        return []
    clean: list[dict[str, str]] = []
    seen_titles: set[str] = set()
    seen_descs: set[str] = set()
    reject_sft = kind == "showcase"
    for raw in items:
        if not isinstance(raw, dict):
            continue
        title = _clean_item_text(raw.get("title"), reject_sft_boilerplate=reject_sft)
        desc = _clean_item_text(raw.get("description"), reject_sft_boilerplate=reject_sft)
        meta = _clean_item_text(raw.get("meta"), reject_sft_boilerplate=reject_sft)
        if not title or not desc:
            continue
        t_key = title.lower().rstrip("?")
        d_key = desc.lower()
        # Reject duplicate card titles OR identical repeated card descriptions!
        if t_key in seen_titles or d_key in seen_descs:
            continue
        seen_titles.add(t_key)
        seen_descs.add(d_key)
        if kind == "showcase":
            meta = re.sub(r"^\d{1,4}\s*[·.]\s*", "", meta).strip()
            clean.append({"title": title, "meta": meta, "description": desc})
        elif kind == "faq":
            q = title if title.endswith("?") else f"{title}?"
            clean.append({"title": q, "meta": meta, "description": desc})
        else:
            clean.append({"title": title, "meta": meta, "description": desc})
    return clean


def find_incomplete_content(
    bp: dict[str, Any],
    brand_title: str,
    natural_prompt_mode: bool,
    prompt_lang: str = "en",
) -> dict[str, Any]:
    """
    Detect:
      1) Business sections (`pricing`, `faq`, `metrics_strip`, `cta_banner`) missing `items[]`/copy
      2) Showcase sections suffering from memorized SFT boilerplate ("Measured system design..."),
         duplicate card titles/descriptions, `< 2` items, or English spillover on Indonesian prompts
      3) Blank/redundant hero, editorial, or footer copy in `--prompt` mode (and EN/ID mismatch).
    """
    secs = (bp.get("composition") or {}).get("sections") or []
    missing: dict[str, Any] = {}
    missing_biz: list[tuple[int, str]] = []
    missing_showcase: list[int] = []
    missing_editorial: list[int] = []
    is_id = prompt_lang == "id"

    for i, sec in enumerate(secs):
        if not isinstance(sec, dict) or i == 0:
            continue
        role = str(sec.get("role", "")).strip().lower()
        layout = str(sec.get("layout", "")).strip().lower()
        is_last = i == len(secs) - 1 and len(secs) >= 3
        kind = "pricing" if ("pricing" in (role, layout) or "plans" in (role, layout)) else (
            "faq" if "faq" in (role, layout) else (
                "metrics_strip" if "metrics_strip" in (role, layout) else (
                    "cta_banner" if "cta_banner" in (role, layout) else ""
                )
            )
        )
        if kind == "pricing":
            items = _valid_business_items("pricing", sec.get("items"))
            has_price = any(CURRENCY_PRICE_RE.search(f"{it['meta']} {it['title']}") for it in items)
            usd_or_en_tier_on_id = is_id and any(
                "$" in f"{it['meta']} {it['title']}"
                or re.match(r"^(?:starter|pro|enterprise|basic|free)\b", it["title"].strip(), re.IGNORECASE)
                for it in items
            )
            lang_bad = is_id and (usd_or_en_tier_on_id or any(_looks_english_mismatch(f"{it['title']} {it['description']}") for it in items))
            if len(items) < 2 or not has_price or lang_bad:
                missing_biz.append((i, "pricing"))
        elif kind == "faq":
            items = _valid_business_items("faq", sec.get("items"))
            lang_bad = is_id and any(_looks_english_mismatch(f"{it['title']} {it['description']}") for it in items)
            if len(items) < 2 or lang_bad:
                missing_biz.append((i, "faq"))
        elif kind == "metrics_strip":
            items = _valid_business_items("metrics_strip", sec.get("items"))
            if len(items) < 2:
                missing_biz.append((i, "metrics_strip"))
        elif kind == "cta_banner":
            if not _clean_item_text(sec.get("subcopy")) or GENERIC_CTA_RE.match(str(sec.get("ctaLabel") or "").strip()):
                missing_biz.append((i, "cta_banner"))
        elif natural_prompt_mode and (role in ("showcase", "gallery") or layout in ("staggered_bento", "editorial_index")):
            raw_items = sec.get("items") if isinstance(sec.get("items"), list) else []
            clean_items = _valid_business_items("showcase", raw_items)
            had_dups_or_boilerplate = len(clean_items) < len(raw_items)
            lang_bad = is_id and (
                _looks_english_mismatch(str(sec.get("headline") or ""))
                or any(_looks_english_mismatch(f"{it['title']} {it['description']}") for it in clean_items)
            )
            if len(clean_items) < 3 or had_dups_or_boilerplate or lang_bad:
                missing_showcase.append(i)
        elif natural_prompt_mode and not is_last and role != "footer":
            cur_hl = str(sec.get("headline") or "").strip()
            cur_sub = str(sec.get("subcopy") or "").strip()
            if not cur_sub or cur_sub.lower() == cur_hl.lower() or SFT_BOILERPLATE_RE.search(cur_sub) or (
                is_id and (_looks_english_mismatch(cur_hl) or _looks_english_mismatch(cur_sub))
            ):
                missing_editorial.append(i)

    if missing_biz:
        missing["business"] = missing_biz
    if missing_showcase:
        missing["showcase"] = missing_showcase
    if missing_editorial:
        missing["editorial"] = missing_editorial

    if natural_prompt_mode and secs and isinstance(secs[0], dict):
        hero = secs[0]
        hero_head = str(hero.get("headline") or "").strip()
        hero_sub = str(hero.get("subcopy") or "").strip()
        hero_cta = str(hero.get("ctaLabel") or "").strip()
        other_heads = {
            str(s.get("headline") or "").strip().lower()
            for s in secs[1:]
            if isinstance(s, dict)
        }
        needs_hero_copy = (
            not hero_sub
            or hero_sub.lower() == hero_head.lower()
            or hero_sub.lower() in other_heads
            or hero_head.lower() == brand_title.strip().lower()
            or (is_id and (_looks_english_mismatch(hero_head) or _looks_english_mismatch(hero_sub) or GENERIC_CTA_RE.match(hero_cta)))
        )
        if needs_hero_copy:
            missing["hero"] = True

    if natural_prompt_mode and len(secs) >= 2 and isinstance(secs[-1], dict):
        foot = secs[-1]
        foot_hl = str(foot.get("headline") or "").strip()
        foot_sub = str(foot.get("subcopy") or "").strip()
        if not foot_sub or (is_id and (_looks_english_mismatch(foot_hl) or _looks_english_mismatch(foot_sub))):
            missing["footer"] = len(secs) - 1

    return missing


def build_business_fill_prompt(
    brand_title: str,
    category: str,
    user_context: str,
    missing: dict[str, Any],
    prompt_lang: str = "en",
) -> str:
    is_id = prompt_lang == "id"
    price_ex = ("Rp 0", "Rp 149.000/bln", "Rp 499.000/bln") if is_id else ("$0/mo", "$49/mo", "$249/mo")
    pop_tag = "Populer" if is_id else "Popular"
    requested_keys: list[str] = []
    if missing.get("hero"):
        requested_keys.append(
            '  "hero": {"headline": "punchy 4-8 word value proposition headline", '
            '"subcopy": "1 crisp concrete sentence describing what the brand/product offers", '
            '"ctaLabel": "2-3 word action CTA"}'
        )
    if missing.get("showcase"):
        requested_keys.append(
            '  "showcase": {"headline": "2-4 word section heading", "subcopy": "1 concrete intro sentence", "items": ['
            '{"title": "distinct item/work 1", "meta": "short category/tag", "description": "unique concrete 1-sentence description"}, '
            '{"title": "distinct item/work 2", "meta": "short category/tag", "description": "completely different 1-sentence description"}, '
            '{"title": "distinct item/work 3", "meta": "short category/tag", "description": "completely different 1-sentence description"}]}'
        )
    if missing.get("editorial"):
        requested_keys.append(
            '  "editorial": {"headline": "2-4 word craft/approach heading", '
            '"subcopy": "2 concrete sentences about the studio/product craft, process, or philosophy"}'
        )
    kinds = {kind for _, kind in missing.get("business", [])}
    if "pricing" in kinds:
        if is_id:
            requested_keys.append(
                '  "pricing": {"subcopy": "1 kalimat pengantar paket harga dalam Bahasa Indonesia", "items": ['
                '{"title": "Paket Dasar", "meta": "Rp 15 Juta", "description": "cakupan layanan konkret dalam Bahasa Indonesia"}, '
                '{"title": "Paket Lengkap (Populer)", "meta": "Rp 45 Juta", "description": "cakupan layanan konkret dalam Bahasa Indonesia"}, '
                '{"title": "Paket Terima Kunci", "meta": "Rp 120 Juta", "description": "cakupan layanan konkret dalam Bahasa Indonesia"}]}'
            )
        else:
            requested_keys.append(
                f'  "pricing": {{"subcopy": "1 short line introducing plans", "items": ['
                f'{{"title": "Starter", "meta": "{price_ex[0]}", "description": "concrete inclusions"}}, '
                f'{{"title": "Pro ({pop_tag})", "meta": "{price_ex[1]}", "description": "concrete inclusions"}}, '
                f'{{"title": "Enterprise", "meta": "{price_ex[2]}", "description": "concrete inclusions"}}]}}'
            )
    if "faq" in kinds:
        requested_keys.append(
            '  "faq": {"subcopy": "1 short line introducing FAQ", "items": ['
            '{"title": "Concrete domain question 1?", "description": "Clear 1-sentence answer."}, '
            '{"title": "Concrete domain question 2?", "description": "Clear 1-sentence answer."}, '
            '{"title": "Concrete domain question 3?", "description": "Clear 1-sentence answer."}]}'
        )
    if "metrics_strip" in kinds:
        requested_keys.append(
            '  "metrics_strip": {"items": ['
            '{"title": "concrete figure", "meta": "short label", "description": "1 short context line"} '
            '(3-4 items)]}'
        )
    if "cta_banner" in kinds:
        requested_keys.append(
            '  "cta_banner": {"headline": "short conversion headline", '
            '"subcopy": "1 concrete sentence", "ctaLabel": "2-3 word action CTA"}'
        )
    if "footer" in missing:
        requested_keys.append(
            '  "footer": {"headline": "short invitation/contact heading", '
            '"subcopy": "1 crisp contact/location line including a realistic contact email for this brand"}'
        )

    lang_rule = (
        "CRITICAL LANGUAGE RULE: Write EVERY SINGLE FIELD (headlines, subcopy, CTA, titles, meta, descriptions) "
        "100% in natural Bahasa Indonesia — ZERO English phrases!"
        if is_id
        else "CRITICAL LANGUAGE RULE: Write every field 100% in crisp natural English."
    )
    return (
        f"Brand: {brand_title}\n"
        f"Category: {category}\n"
        f"User Brief: {user_context}\n\n"
        f"{lang_rule}\n"
        "NEVER repeat titles or reuse the same description across items; NEVER use generic phrases like "
        "'Measured system design', 'Archive Edition', 'Monograph I', 'dark-mode', or 'light-mode'.\n"
        "Generate ONLY ONE raw JSON object with the exact keys below:\n{\n"
        + ",\n".join(requested_keys)
        + "\n}"
    )


def apply_business_fill(
    bp: dict[str, Any],
    fill_obj: dict[str, Any],
    missing: dict[str, Any],
    brand_title: str,
    prompt_lang: str = "en",
) -> tuple[dict[str, Any], list[str]]:
    out = copy.deepcopy(bp)
    notes: list[str] = []
    secs = (out.get("composition") or {}).get("sections") or []
    if not isinstance(fill_obj, dict) or not secs:
        return out, notes
    is_id = prompt_lang == "id"

    other_heads = {str(s.get("headline") or "").strip().lower() for s in secs[1:] if isinstance(s, dict)}
    if missing.get("hero") and isinstance(fill_obj.get("hero"), dict) and isinstance(secs[0], dict):
        hero = secs[0]
        hf = fill_obj["hero"]
        new_head = _clean_item_text(hf.get("headline"), reject_sft_boilerplate=True)
        new_sub = _clean_item_text(hf.get("subcopy"), reject_sft_boilerplate=True)
        new_cta = _clean_item_text(hf.get("ctaLabel"), reject_sft_boilerplate=True)
        cur_head = str(hero.get("headline") or "").strip()
        cur_sub = str(hero.get("subcopy") or "").strip()
        if new_head and (cur_head.lower() == brand_title.strip().lower() or (is_id and _looks_english_mismatch(cur_head))):
            cleaned_head = re.sub(r"\b(?:dark|light)[-\s]mode\b\s*", "", new_head, flags=re.IGNORECASE).strip(" -:")
            if cleaned_head:
                hero["headline"] = cleaned_head
                notes.append("enriched hero headline from focused fill")
        if new_sub and new_sub.lower() not in other_heads and (
            not cur_sub
            or cur_sub.lower() == cur_head.lower()
            or cur_sub.lower() in other_heads
            or (is_id and _looks_english_mismatch(cur_sub))
        ):
            hero["subcopy"] = new_sub
            notes.append("filled missing/redundant hero subcopy")
        if new_cta and not GENERIC_CTA_RE.match(new_cta) and new_cta.lower() not in other_heads:
            cur_cta = str(hero.get("ctaLabel") or "").strip()
            if not cur_cta or GENERIC_CTA_RE.match(cur_cta) or cur_cta.lower() in other_heads or (is_id and _looks_english_mismatch(cur_cta)):
                hero["ctaLabel"] = new_cta
                notes.append(f"upgraded hero ctaLabel -> '{new_cta}'")

    if missing.get("showcase") and isinstance(fill_obj.get("showcase"), dict):
        sb = fill_obj["showcase"]
        valid_sc = _valid_business_items("showcase", sb.get("items"))
        if len(valid_sc) >= 2:
            for sec_idx in missing["showcase"]:
                if sec_idx < len(secs) and isinstance(secs[sec_idx], dict):
                    sec = secs[sec_idx]
                    sec["items"] = copy.deepcopy(valid_sc[:4])
                    sec["cardCount"] = len(sec["items"])
                    shl = _clean_item_text(sb.get("headline"), reject_sft_boilerplate=True)
                    ssub = _clean_item_text(sb.get("subcopy"), reject_sft_boilerplate=True)
                    if shl and (is_id and _looks_english_mismatch(str(sec.get("headline") or ""))):
                        sec["headline"] = shl
                    if ssub and ssub.lower() != str(sec.get("headline") or "").strip().lower():
                        sec["subcopy"] = ssub
                    notes.append(f"refreshed showcase section[{sec_idx}] with {len(sec['items'])} unique domain items")

    if missing.get("editorial") and isinstance(fill_obj.get("editorial"), dict):
        eb = fill_obj["editorial"]
        ehl = _clean_item_text(eb.get("headline"), reject_sft_boilerplate=True)
        esub = _clean_item_text(eb.get("subcopy"), reject_sft_boilerplate=True)
        for sec_idx in missing["editorial"]:
            if sec_idx < len(secs) and isinstance(secs[sec_idx], dict):
                sec = secs[sec_idx]
                if ehl and (not sec.get("headline") or (is_id and _looks_english_mismatch(str(sec.get("headline") or "")))):
                    sec["headline"] = ehl
                if esub and esub.lower() != str(sec.get("headline") or "").strip().lower():
                    sec["subcopy"] = esub
                    notes.append(f"enriched editorial section[{sec_idx}] copy")

    for sec_idx, kind in missing.get("business", []):
        if sec_idx >= len(secs) or not isinstance(secs[sec_idx], dict):
            continue
        sec = secs[sec_idx]
        block = fill_obj.get(kind)
        if kind in ("pricing", "faq", "metrics_strip"):
            raw_items = block.get("items") if isinstance(block, dict) else (block if isinstance(block, list) else None)
            valid = _valid_business_items(kind, raw_items)
            if valid:
                sec["layout"] = kind
                sec["items"] = valid[:4]
                sec["cardCount"] = len(sec["items"])
                sec_hl = str(sec.get("headline") or "").strip().lower()
                cur_sub = str(sec.get("subcopy") or "").strip()
                if cur_sub.lower() == sec_hl or (is_id and _looks_english_mismatch(cur_sub)):
                    sec["subcopy"] = ""
                    cur_sub = ""
                if isinstance(block, dict):
                    sub = _clean_item_text(block.get("subcopy"))
                    if sub and sub.lower() != sec_hl and not cur_sub:
                        sec["subcopy"] = sub
                notes.append(f"populated {kind} section[{sec_idx}] with {len(sec['items'])} items")
        elif kind == "cta_banner" and isinstance(block, dict):
            sec["layout"] = "cta_banner"
            hl = _clean_item_text(block.get("headline"))
            sub = _clean_item_text(block.get("subcopy"))
            cta = _clean_item_text(block.get("ctaLabel"))
            if hl:
                sec["headline"] = hl
            if sub:
                sec["subcopy"] = sub
            if cta and not GENERIC_CTA_RE.match(cta):
                sec["ctaLabel"] = cta
            notes.append(f"populated cta_banner section[{sec_idx}]")

    if "footer" in missing and isinstance(fill_obj.get("footer"), dict):
        f_idx = int(missing["footer"])
        if 0 <= f_idx < len(secs) and isinstance(secs[f_idx], dict):
            foot = secs[f_idx]
            fb = fill_obj["footer"]
            fhl = _clean_item_text(fb.get("headline"), reject_sft_boilerplate=True)
            fsub = _clean_item_text(fb.get("subcopy"), reject_sft_boilerplate=True)
            if fhl and (not foot.get("headline") or (is_id and _looks_english_mismatch(str(foot.get("headline") or "")))):
                foot["headline"] = fhl
            if fsub:
                foot["subcopy"] = fsub
                notes.append(f"populated footer section[{f_idx}] contact copy")

    return out, notes


def _select_unsplash_pool(prompt_text: str, category: str) -> str:
    low = f"{prompt_text} {category}".lower()
    if re.search(r"\b(?:kopi|coffee|roastery|cafe|kafe|bakery|kuliner|restoran|restaurant|tea|teh|matcha|cokelat)\b", low):
        return "coffee_culinary"
    if category == "developer platform":
        return "developer"
    if category == "commerce storefront":
        return "commerce"
    if category == "editorial magazine":
        return "editorial"
    if category == "creative agency":
        return "agency"
    return "architecture"


def prepare_auto_images(
    prompt_text: str,
    brand_title: str,
    category: str,
    compile_out: Path,
    explicit_auto: bool = False,
    base_url_override: str | None = None,
) -> Path | None:
    """
    Download 4 curated domain-matched photographs into `<compile_out>/assets/` and emit
    `<compile_out>/assets/auto-manifest.json` so HTML previews and Vite React builds have
    real local photography offline. Degrades cleanly to `None` if offline.
    """
    pool_name = _select_unsplash_pool(prompt_text, category)
    ids = CURATED_UNSPLASH_POOLS[pool_name]
    offset = sum(ord(c) for c in (brand_title or "brand")) % len(ids)
    ordered = [ids[(offset + i) % len(ids)] for i in range(min(4, len(ids)))]

    assets_dir = compile_out / "assets"
    assets_dir.mkdir(parents=True, exist_ok=True)
    slots = [("hero.jpg", 1400), ("item-1.jpg", 1000), ("item-2.jpg", 1000), ("item-3.jpg", 1000)]

    def fetch_one(idx: int, filename: str, width: int) -> tuple[str, bool]:
        pid = ordered[idx % len(ordered)]
        dst = assets_dir / filename
        if dst.exists() and dst.stat().st_size >= 2048:
            return filename, True
        if base_url_override:
            url = f"{base_url_override.rstrip('/')}/{filename}"
        else:
            url = f"https://images.unsplash.com/photo-{pid}?auto=format&fit=crop&w={width}&q=82"
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
        try:
            with urllib.request.urlopen(req, timeout=10) as resp:
                data = resp.read()
            if len(data) < 1024:
                return filename, False
            dst.write_bytes(data)
            return filename, True
        except Exception:
            return filename, False

    downloaded: dict[str, str] = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as ex:
        futs = [ex.submit(fetch_one, i, fname, w) for i, (fname, w) in enumerate(slots)]
        for f in futs:
            fname, ok = f.result()
            if ok:
                downloaded[fname] = f"./assets/{fname}"

    if not downloaded:
        print("[design-generate] note: auto-images skipped (offline or download failed); using SVG motifs", file=sys.stderr)
        return None

    manifest: dict[str, Any] = {}
    # Keep crisp technical spec diagram in hero for developer platforms unless --auto-images was passed explicitly
    if "hero.jpg" in downloaded and (category != "developer platform" or explicit_auto):
        manifest["hero"] = downloaded["hero.jpg"]
    item_imgs = [downloaded[k] for k in ("item-1.jpg", "item-2.jpg", "item-3.jpg") if k in downloaded]
    if item_imgs:
        manifest["items"] = item_imgs
        manifest["sections"] = {"editorial": item_imgs[-1]}

    manifest_path = compile_out / "auto-assets.json"
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print(
        f"[design-generate] downloaded {len(downloaded)} curated '{pool_name}' photo(s) -> {assets_dir}",
        file=sys.stderr,
    )
    return manifest_path


def generate_remote(url: str, system: str, user_prompt: str, max_new_tokens: int, temperature: float) -> str:
    endpoint = url.rstrip("/") + "/generate"
    payload = json.dumps({
        "system": system,
        "prompt": user_prompt,
        "max_new_tokens": max_new_tokens,
        "temperature": temperature,
    }).encode("utf-8")
    req = urllib.request.Request(
        endpoint,
        data=payload,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=300) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    if "error" in data:
        raise RuntimeError(f"Remote server error: {data['error']}")
    print(
        f"[design-generate] remote GPU generated {data.get('tokens', '?')} tok in "
        f"{data.get('elapsed_sec', '?')}s ({data.get('tok_per_sec', '?')} tok/s)",
        file=sys.stderr,
    )
    return str(data["raw_output"])


def _extract_chat_content(data: dict[str, Any]) -> str:
    choices = data.get("choices")
    if not isinstance(choices, list) or not choices:
        raise RuntimeError(f"OpenAI-compatible API returned no choices: {str(data)[:300]}")
    msg = choices[0].get("message") or {}
    content = msg.get("content", "")
    if isinstance(content, list):
        parts = [str(p.get("text", "")) for p in content if isinstance(p, dict)]
        content = "".join(parts)
    if not isinstance(content, str) or not content.strip():
        raise RuntimeError("OpenAI-compatible API returned empty message content")
    return content.strip()


class FatalBackendError(RuntimeError):
    """Non-retryable backend error (invalid auth, model access denied, exhausted billing/quota, missing deps)."""


_BILLING_QUOTA_RE = re.compile(
    r"insufficient[_\s-]*(?:quota|balance|credit|funds)|quota\s+exceeded|billing|out\s+of\s+credit|saldo|balance\s+is\s+not\s+enough|not\s+purchased",
    re.IGNORECASE,
)


def _tsx_cmd() -> list[str]:
    local_tsx = ROOT / "node_modules" / ".bin" / "tsx"
    if local_tsx.exists():
        return [str(local_tsx)]
    return ["npx", "tsx"]


def open_in_browser(target: Path) -> bool:
    """Open an HTML file in the system browser when --open is requested; returns False if headless/unsupported."""
    abs_path = target.resolve()
    if not abs_path.exists():
        return False
    try:
        if sys.platform == "darwin":
            subprocess.Popen(["open", str(abs_path)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            return True
        if os.name == "nt":
            os.startfile(str(abs_path))  # type: ignore[attr-defined]
            return True
        if os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY"):
            opener = shutil.which("xdg-open")
            if opener:
                subprocess.Popen([opener, str(abs_path)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                return True
    except Exception:
        return False
    return False


def generate_openai_api(
    api_base: str,
    api_model: str,
    api_key: str,
    system: str,
    user_prompt: str,
    max_new_tokens: int,
    temperature: float,
    timeout: int = 180,
) -> str:
    """
    Call any OpenAI-compatible `/chat/completions` endpoint (OpenAI, OpenRouter, DeepSeek, Groq,
    Together, Ollama `/v1`, vLLM, LM Studio) using Python stdlib only.
    Automatically retries without `response_format` if the endpoint rejects JSON mode with HTTP 400/422.
    Fails fast with `FatalBackendError` on auth (401/403), invalid endpoint/model (404), or billing/quota (429).
    """
    base = api_base.rstrip("/")
    endpoint = base if base.endswith("/chat/completions") else f"{base}/chat/completions"
    headers = {"Content-Type": "application/json"}
    if api_key.strip():
        headers["Authorization"] = f"Bearer {api_key.strip()}"

    body_base: dict[str, Any] = {
        "model": api_model,
        "messages": [
            {"role": "system", "content": system},
            {"role": "user", "content": user_prompt},
        ],
        "temperature": temperature,
        "max_tokens": max_new_tokens,
    }

    t0 = time.monotonic()
    for use_json_mode in (True, False):
        body = dict(body_base)
        if use_json_mode:
            body["response_format"] = {"type": "json_object"}
        req = urllib.request.Request(
            endpoint,
            data=json.dumps(body).encode("utf-8"),
            headers=headers,
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            elapsed = time.monotonic() - t0
            usage = data.get("usage") or {}
            comp_tok = usage.get("completion_tokens", "?")
            print(
                f"[design-generate] API ({api_model}) generated {comp_tok} tok in {elapsed:.1f}s",
                file=sys.stderr,
            )
            return _extract_chat_content(data)
        except urllib.error.HTTPError as exc:
            err_body = ""
            try:
                err_body = exc.read().decode("utf-8", errors="replace")[:400]
            except Exception:
                pass
            if use_json_mode and exc.code in (400, 422):
                continue
            if exc.code in (401, 403, 404) or (exc.code == 429 and _BILLING_QUOTA_RE.search(err_body)):
                hint = (
                    "Check --api-key / DESIGN_API_KEY / OPENAI_API_KEY and model access/billing."
                    if exc.code in (401, 403, 429)
                    else "Check --api-base URL and --api-model name."
                )
                raise FatalBackendError(
                    f"Fatal API HTTP {exc.code} from {endpoint} (model={api_model}): {err_body}\n  Hint: {hint}"
                ) from exc
            raise RuntimeError(f"OpenAI-compatible API HTTP {exc.code} from {endpoint}: {err_body}") from exc
    raise RuntimeError(f"OpenAI-compatible API failed for {endpoint}")


def _append_compile_flags(cmd: list[str], args: argparse.Namespace) -> None:
    if args.render:
        cmd.append("--render")
    if args.react:
        cmd.append("--react")
    if args.grammar and args.grammar != "auto":
        cmd.extend(["--grammar", args.grammar])
    if args.domain:
        cmd.extend(["--domain", args.domain])
    if args.assets:
        cmd.extend(["--assets", str(args.assets.resolve())])
    if args.no_fallbacks:
        cmd.append("--no-fallbacks")
    if args.hero_variants and args.hero_variants != "strategy":
        cmd.extend(["--hero-variants", args.hero_variants])


def main() -> None:
    ap = argparse.ArgumentParser(description="Generate or upgrade design-intent/1.0 blueprints (local LoRA, remote GPU, or OpenAI-compatible API)")
    ap.add_argument("--adapter", type=Path, default=DEFAULT_ADAPTER)
    ap.add_argument("--remote", type=str, default=None, help="Remote LoRA GPU server URL (e.g. http://100.94.221.7:8787)")
    ap.add_argument("--api-base", type=str, default=None, help="OpenAI-compatible API base URL (e.g. https://api.openai.com/v1 or http://localhost:11434/v1; env DESIGN_API_BASE)")
    ap.add_argument("--api-model", type=str, default=None, help="Model name for --api-base (e.g. gpt-4o-mini, deepseek-chat, qwen2.5:7b; env DESIGN_API_MODEL)")
    ap.add_argument("--api-key", type=str, default=None, help="Bearer API key (defaults to DESIGN_API_KEY or OPENAI_API_KEY; optional for local servers)")
    ap.add_argument("--api-timeout", type=int, default=180, help="HTTP timeout in seconds for --api-base calls")
    ap.add_argument("--base-model", type=str, default=None)
    ap.add_argument("--device", choices=["auto", "cuda", "cpu"], default="auto")
    ap.add_argument("--load-4bit", dest="load_4bit", action="store_true", default=None, help="Force 4-bit NF4 loading (works on GPU & CPU)")
    ap.add_argument("--no-4bit", dest="load_4bit", action="store_false", help="Disable 4-bit quantization (use fp16/fp32)")
    ap.add_argument("--prompt", type=str, default=None, help="Natural one-sentence design brief (EN or ID), e.g. 'Dark-mode Postgres platform called VoltDB with pricing and FAQ'")
    ap.add_argument("--title", type=str, default=None, help="Brand / page title (defaults to 'Atelier Nord' in brief mode; optional in --prompt/--upgrade)")
    ap.add_argument("--category", type=str, default=None, help="Discipline / category (auto-inferred in --prompt mode; defaults to 'editorial studio' in structured mode)")
    ap.add_argument("--sections", type=str, default="", help="Pipe-separated 'Role: Headline :: Subcopy | ...'")
    ap.add_argument("--notes", type=str, default="")
    ap.add_argument("--brief-file", type=Path, default=None)
    ap.add_argument("--upgrade", type=Path, default=None, help="Path to a generic blueprint JSON to upgrade")
    ap.add_argument("--critique", type=str, default="", help="Optional craft-verifier critique text for --upgrade")
    ap.add_argument("--variants", type=int, default=1, help="Number of diverse winning variants to select & export via Brief-Fit ranker (e.g. 3)")
    ap.add_argument("--pool", type=int, default=None, help="Candidate pool size sampled before Brief-Fit ranking (default: 1 when --variants=1, else max(variants+2, 4))")
    ap.add_argument("--concurrency", type=int, default=None, help="Max concurrent generation requests for --remote/--api-base in multi-variant mode (default: min(pool, 4); always 1 for local LoRA)")
    ap.add_argument("--min-distance", type=float, default=0.15, help="Minimum pairwise blueprint distance for --variants > 1 (default: 0.15)")
    ap.add_argument("--prior-train", type=Path, default=None, help="Optional training JSONL path for BriefDesignPrior")
    ap.add_argument("--keep-pool", action="store_true", help="Keep raw candidate pool directory after multi-variant ranking")
    ap.add_argument("--temperature", type=float, default=None, help="Sampling temperature (default: 0.0 for single-shot, 0.7 for --variants/--pool > 1)")
    ap.add_argument("--max-new-tokens", type=int, default=1800)
    ap.add_argument("--retries", type=int, default=1, help="Max validation retries per candidate if JSON parse/schema fails")
    ap.add_argument("--out", type=Path, default=None, help="Save top-ranked validated blueprint JSON to this path")
    ap.add_argument("--compile-out", type=Path, default=None, help="Compile generated blueprint(s) into HTML + ST-DIR (+ gallery.html for multi-variant)")
    ap.add_argument("--render", action="store_true", help="With --compile-out, also render, score, and run desktop+mobile QA (acts as hard gate in multi-variant ranking)")
    ap.add_argument("--react", action="store_true", help="With --compile-out, also export buildable Vite + React 19 + Tailwind CSS v4 project(s)")
    ap.add_argument("--grammar", type=str, default="auto", help="With --compile-out, select design grammar: auto|legacy|swiss_monograph|dev_bento_spec|brutalist_poster|commerce_lookbook|editorial_magazine")
    ap.add_argument("--domain", type=str, default=None, help="Optional host hint for grammar inference & Brief-Fit ranking (e.g. acme.shop)")
    ap.add_argument("--assets", type=Path, default=None, help="With --compile-out, optional image asset manifest JSON")
    ap.add_argument("--auto-images", dest="auto_images", action="store_true", default=None, help="Download curated domain photography into <compile-out>/assets/ (auto-enabled in --prompt mode unless --no-auto-images)")
    ap.add_argument("--no-auto-images", dest="auto_images", action="store_false", help="Disable automatic curated photo downloads (use SVG motifs only)")
    ap.add_argument("--no-fallbacks", action="store_true", help="With --compile-out, disable contextual grammar defaults")
    ap.add_argument("--hero-variants", choices=["strategy", "content"], default="strategy", help="With --compile-out, hero variant policy (default: strategy)")
    ap.add_argument("--strict-qa", action="store_true", help="With --render in multi-variant mode, exit non-zero if 0 candidates pass all QA gates")
    ap.add_argument("--open", action="store_true", help="With --compile-out, open gallery.html (or index.html) in the default browser after export")
    args = ap.parse_args()

    # Resolve all caller-supplied paths against the caller's CWD before invoking TS tools inside ROOT.
    if args.out is not None:
        args.out = args.out.resolve()
    if args.compile_out is not None:
        args.compile_out = args.compile_out.resolve()
    if args.brief_file is not None:
        args.brief_file = args.brief_file.resolve()
    if args.upgrade is not None:
        args.upgrade = args.upgrade.resolve()
    if args.prior_train is not None:
        args.prior_train = args.prior_train.resolve()
    if args.assets is not None:
        args.assets = args.assets.resolve()

    variants_k = max(1, int(args.variants))
    pool_n = int(args.pool) if args.pool is not None else (1 if variants_k == 1 else max(variants_k + 2, 4))
    pool_n = max(pool_n, variants_k)
    temperature = args.temperature if args.temperature is not None else (0.7 if pool_n > 1 else 0.0)

    # Resolve backend configuration (API > remote > local LoRA)
    api_base = args.api_base or os.environ.get("DESIGN_API_BASE")
    api_model = args.api_model or os.environ.get("DESIGN_API_MODEL")
    api_key = args.api_key if args.api_key is not None else (os.environ.get("DESIGN_API_KEY") or os.environ.get("OPENAI_API_KEY") or "")
    if api_model and not api_base:
        api_base = "https://api.openai.com/v1"
    if api_base and not api_model:
        ap.error("--api-base requires --api-model (or DESIGN_API_MODEL env var)")
    use_api = bool(api_base and api_model)

    source_sections: list[dict[str, Any]] | None = None
    brand_title = args.title or ""
    prompt_lang = "en"

    if args.upgrade:
        system = SYSTEM_UPGRADE
        generic_bp = json.loads(args.upgrade.read_text(encoding="utf-8"))
        source_sections = (generic_bp.get("composition") or {}).get("sections") or []
        # NEVER fall back brandName to hero headline! Priority: explicit input brandName > explicit --title > contact email domain > ""
        brand_title = (
            str(generic_bp.get("brandName") or "").strip()
            or (args.title.strip() if args.title else "")
            or infer_brand_from_sections(source_sections)
        )
        category = str(generic_bp.get("archetype", args.category or "editorial studio")).replace("_", " ")
        outline = [
            {
                "role": str(s.get("role", "section")),
                "headline": str(s.get("headline", "")),
                "subcopy": str(s.get("subcopy", "")),
            }
            for s in source_sections
            if isinstance(s, dict)
        ]
        # Reconstruct the EXACT compact brief + generic summary prompt format used during v3.1 SFT/DPO training!
        prompt_brand = brand_title or category.title()
        brief = build_brief_prompt(prompt_brand, category, outline, args.notes)
        typo = (generic_bp.get("theme") or {}).get("typography") or {}
        disp_fam = typo.get("displayFamily", "Roboto")
        scale_ratio = typo.get("scaleRatio", 2.25)
        critique = args.critique or (
            f"- custom_font_flag: Using generic system/template font ({disp_fam}); switch BOTH displayFamily and bodyFamily to real allowlisted typefaces (spaces, never URL '+' or 'Pro' suffix).\n"
            f"- type_range & log_font_variety: Scale ratio ({scale_ratio}x) is flat; condense to 4-5 disciplined levels (4.5x-7.5x contrast, never > 8.5x).\n"
            "- equal_row_fraction: Repeated uniform 3-column card rows detected; upgrade into editorial_index or staggered_bento with populated showcase items[].\n"
            "- hero & kinetics: Establish brief-appropriate heroStrategy (monumental_type_stage, asymmetric_split, or full_bleed_overlay) with heightScreens <= 0.95."
        )
        user_prompt = (
            f"{brief}\n\n"
            f"CURRENT GENERIC BLUEPRINT SUMMARY (scored GENERIC by craft-verifier):\n"
            f"{summarize_generic_blueprint(generic_bp)}\n\n"
            f"CRAFT-VERIFIER CRITIQUE:\n{critique}\n\n"
            "Emit the upgraded `design-intent/1.0` JSON blueprint only."
        )
    elif args.brief_file:
        system = SYSTEM_BRIEF
        user_prompt = args.brief_file.read_text(encoding="utf-8")
        outline = []
        category = args.category or "editorial studio"
        fill_context = ""
    elif args.prompt:
        system = SYSTEM_BRIEF
        if PLACEHOLDER_PROMPT_RE.match(args.prompt):
            print(
                "[design-generate] NOTE: You passed the example placeholder prompt ('Tulis ide website Anda di sini'). "
                "Pass a real brand/product description for tailored copy!",
                file=sys.stderr,
            )
        prompt_lang = detect_prompt_language(args.prompt)
        brand_title, category, outline, combined_notes = parse_natural_prompt(
            args.prompt,
            title_override=args.title,
            category_override=args.category,
            sections_raw=args.sections,
            notes=args.notes,
        )
        user_prompt = build_brief_prompt(brand_title, category, outline, combined_notes)
        fill_context = combined_notes
        print(
            f"[design-generate] parsed --prompt -> brand='{brand_title}', category='{category}', lang={prompt_lang}, sections={len(outline)}",
            file=sys.stderr,
        )
    else:
        system = SYSTEM_BRIEF
        brand_title = args.title or "Atelier Nord"
        category = args.category or "editorial studio"
        outline = parse_sections_arg(args.sections, brand_title)
        user_prompt = build_brief_prompt(brand_title, category, outline, args.notes)
        fill_context = args.notes or f"{brand_title} ({category})"

    model = tokenizer = None
    if not use_api and not args.remote:
        try:
            model, tokenizer = load_model(args.adapter, args.base_model, args.device, args.load_4bit)
        except FatalBackendError as exc:
            print(f"ERROR: {exc}", file=sys.stderr)
            sys.exit(1)

    def call_backend(sys_prompt: str, usr_prompt: str, max_tok: int, temp: float) -> str:
        if use_api:
            return generate_openai_api(
                api_base=str(api_base),
                api_model=str(api_model),
                api_key=api_key,
                system=sys_prompt,
                user_prompt=usr_prompt,
                max_new_tokens=max_tok,
                temperature=temp,
                timeout=args.api_timeout,
            )
        if args.remote:
            return generate_remote(args.remote, sys_prompt, usr_prompt, max_tok, temp)
        return generate_once(model, tokenizer, sys_prompt, usr_prompt, max_tok, temp)

    allow_business_fill = not args.upgrade and not args.brief_file
    cached_fill: dict[str, Any] = {}

    def maybe_fill_business_content(bp_cand: dict[str, Any]) -> tuple[dict[str, Any], list[str]]:
        if not allow_business_fill:
            return bp_cand, []
        missing = find_incomplete_content(bp_cand, brand_title, natural_prompt_mode=bool(args.prompt), prompt_lang=prompt_lang)
        if not missing:
            return bp_cand, []

        needed_keys: set[str] = {kind for _, kind in missing.get("business", [])}
        for top_k in ("hero", "showcase", "editorial", "footer"):
            if top_k in missing:
                needed_keys.add(top_k)
        uncached = needed_keys - set(cached_fill.keys())
        if uncached:
            sub_missing: dict[str, Any] = {}
            for top_k in ("hero", "showcase", "editorial", "footer"):
                if top_k in uncached:
                    sub_missing[top_k] = missing[top_k]
            biz_uncached = [(i, k) for i, k in missing.get("business", []) if k in uncached]
            if biz_uncached:
                sub_missing["business"] = biz_uncached
            fill_prompt = build_business_fill_prompt(
                brand_title,
                category,
                fill_context or args.prompt or brand_title,
                sub_missing,
                prompt_lang=prompt_lang,
            )
            print(
                f"[design-generate] running focused copy fill for section(s): {', '.join(sorted(uncached))}...",
                file=sys.stderr,
            )
            last_fill_exc: Exception | None = None
            for fill_try, fill_temp in enumerate((0.35, 0.15)):
                try:
                    prompt_cur = (
                        fill_prompt
                        if fill_try == 0
                        else fill_prompt + "\n\nIMPORTANT: Return strictly valid RFC-8259 JSON with properly escaped quotes and commas."
                    )
                    fill_raw = call_backend(SYSTEM_CONTENT_FILL, prompt_cur, 920, fill_temp)
                    fill_parsed = extract_json(fill_raw)
                    if isinstance(fill_parsed, dict):
                        for k, v in fill_parsed.items():
                            cached_fill[k] = v
                    last_fill_exc = None
                    break
                except FatalBackendError:
                    raise
                except Exception as exc:
                    last_fill_exc = exc
            if last_fill_exc is not None:
                print(
                    f"[design-generate] warning: focused copy fill failed ({last_fill_exc}); keeping base blueprint",
                    file=sys.stderr,
                )

        return apply_business_fill(bp_cand, cached_fill, missing, brand_title, prompt_lang=prompt_lang)

    def sample_one(candidate_idx: int, run_fill: bool = True) -> tuple[dict[str, Any] | None, list[str], list[str]]:
        base_prompt = user_prompt
        if pool_n > 1 and candidate_idx > 0:
            base_prompt = (
                f"{user_prompt}\n\n"
                f"Creative Exploration ({candidate_idx + 1}/{pool_n}): Explore a genuinely distinct typography pairing, "
                "palette contrast, or hero composition compared to typical defaults while strictly honoring every explicit user requirement above."
            )
        last_errs: list[str] = []
        for attempt in range(args.retries + 1):
            temp = temperature if attempt == 0 else max(0.35, temperature)
            prompt_use = (
                base_prompt
                if attempt == 0
                else base_prompt
                + f"\n\nPREVIOUS OUTPUT FAILED VALIDATION ({'; '.join(last_errs)}). Output ONE complete, strictly valid `design-intent/1.0` JSON object including `kinetics.paradigm`."
            )
            raw_text = call_backend(system, prompt_use, args.max_new_tokens, temp)
            try:
                parsed = extract_json(raw_text)
            except Exception as exc:
                last_errs = [f"JSON parse error: {exc}"]
                continue

            candidate, notes = repair_and_ground_blueprint(
                parsed,
                brand_title=brand_title,
                outline=outline,
                brief_text=user_prompt,
                source_sections=source_sections,
            )
            errs = validate_blueprint_dict(candidate)
            if not errs:
                if run_fill:
                    candidate, fill_notes = maybe_fill_business_content(candidate)
                    notes.extend(fill_notes)
                return candidate, notes, []
            last_errs = errs
        return None, [], last_errs

    # ------------------------------------------------------------------
    # Single-shot mode (--variants 1 --pool 1): backwards-compatible path
    # ------------------------------------------------------------------
    if pool_n == 1 and variants_k == 1:
        try:
            bp, repair_notes, last_errors = sample_one(0)
        except FatalBackendError as exc:
            print(f"ERROR: {exc}", file=sys.stderr)
            sys.exit(1)
        if bp is None:
            print(
                "ERROR: Generated blueprint failed schema validation after retries — refusing to write invalid artifact:\n  - "
                + "\n  - ".join(last_errors),
                file=sys.stderr,
            )
            sys.exit(1)

        for note in repair_notes:
            print(f"[design-generate] {note}", file=sys.stderr)

        pretty = json.dumps(bp, indent=2, ensure_ascii=False)
        out_json = args.out
        if out_json is None and args.compile_out is not None:
            out_json = args.compile_out / "blueprint.json"
        if out_json is not None:
            out_json.parent.mkdir(parents=True, exist_ok=True)
            out_json.write_text(pretty + "\n", encoding="utf-8")
            print(f"Saved validated blueprint -> {out_json}", file=sys.stderr)
        else:
            print(pretty)

        if args.compile_out is not None:
            env_no_img = os.environ.get("DESIGN_NO_AUTO_IMAGES", "").strip().lower() in ("1", "true", "yes")
            want_auto_img = (
                bool(args.auto_images)
                if args.auto_images is not None
                else (bool(args.prompt) and args.assets is None and not env_no_img)
            )
            if want_auto_img and args.assets is None:
                auto_manifest = prepare_auto_images(
                    args.prompt or user_prompt,
                    brand_title,
                    category,
                    args.compile_out,
                    explicit_auto=bool(args.auto_images),
                    base_url_override=os.environ.get("DESIGN_IMAGE_BASE_URL"),
                )
                if auto_manifest is not None:
                    args.assets = auto_manifest
            cmd = [*_tsx_cmd(), str(ROOT / "scripts" / "compile-blueprint.ts"), str(out_json), "--out", str(args.compile_out)]
            _append_compile_flags(cmd, args)
            subprocess.run(cmd, cwd=str(ROOT), check=True)
            if args.open:
                opened = open_in_browser(args.compile_out / "index.html")
                if not opened:
                    print(f"[design-generate] --open skipped (headless/no opener); open manually: {args.compile_out / 'index.html'}", file=sys.stderr)
        return

    # ------------------------------------------------------------------
    # Multi-candidate Best-of-N + Diverse Top-K Variant Pipeline
    # ------------------------------------------------------------------
    can_parallel = use_api or bool(args.remote)
    concurrency = 1 if not can_parallel else max(1, int(args.concurrency) if args.concurrency is not None else min(pool_n, 4))
    par_note = f", concurrency={concurrency}" if concurrency > 1 else ""
    print(
        f"[design-generate] sampling pool of {pool_n} candidates at T={temperature}{par_note} to pick top {variants_k} diverse variant(s)...",
        file=sys.stderr,
    )
    candidates: list[tuple[str, dict[str, Any]]] = []
    failed_count = 0

    def record_result(idx: int, cand: dict[str, Any] | None, notes: list[str], errs: list[str], apply_fill: bool) -> None:
        nonlocal failed_count
        if cand is None:
            failed_count += 1
            print(f"[design-generate] candidate k{idx + 1} rejected ({'; '.join(errs)})", file=sys.stderr)
            return
        if apply_fill:
            cand, fill_notes = maybe_fill_business_content(cand)
            notes = [*notes, *fill_notes]
        for note in notes:
            print(f"[design-generate] [k{idx + 1}] {note}", file=sys.stderr)
        candidates.append((f"k{idx + 1}", cand))

    # Probe k1 first (fails fast with 1 HTTP call on auth/billing errors AND warms cached_fill)
    try:
        c0, n0, e0 = sample_one(0, run_fill=True)
        record_result(0, c0, n0, e0, apply_fill=False)
    except FatalBackendError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        print("[design-generate] Aborting immediately (non-retryable backend/auth error).", file=sys.stderr)
        sys.exit(1)
    except Exception as exc:
        failed_count += 1
        print(f"[design-generate] candidate k1 generation error: {exc}", file=sys.stderr)

    # Fan out k2..kN concurrently when backend supports parallel slots (--remote / --api-base)
    rest_indices = list(range(1, pool_n))
    if rest_indices:
        if concurrency > 1:
            with concurrent.futures.ThreadPoolExecutor(max_workers=min(concurrency, len(rest_indices))) as ex:
                fut_map = {idx: ex.submit(sample_one, idx, False) for idx in rest_indices}
                for idx in rest_indices:
                    try:
                        cand, notes, errs = fut_map[idx].result()
                        record_result(idx, cand, notes, errs, apply_fill=True)
                    except FatalBackendError as exc:
                        print(f"ERROR: {exc}", file=sys.stderr)
                        print("[design-generate] Aborting immediately (non-retryable backend/auth error).", file=sys.stderr)
                        sys.exit(1)
                    except Exception as exc:
                        failed_count += 1
                        print(f"[design-generate] candidate k{idx + 1} generation error: {exc}", file=sys.stderr)
        else:
            for idx in rest_indices:
                try:
                    cand, notes, errs = sample_one(idx, run_fill=True)
                    record_result(idx, cand, notes, errs, apply_fill=False)
                except FatalBackendError as exc:
                    print(f"ERROR: {exc}", file=sys.stderr)
                    print("[design-generate] Aborting immediately (non-retryable backend/auth error).", file=sys.stderr)
                    sys.exit(1)
                except Exception as exc:
                    failed_count += 1
                    print(f"[design-generate] candidate k{idx + 1} generation error: {exc}", file=sys.stderr)

    if not candidates:
        print(f"ERROR: All {pool_n} candidates failed generation/validation.", file=sys.stderr)
        sys.exit(1)

    cleanup_pool = not args.keep_pool
    if args.compile_out is not None:
        pool_dir = args.compile_out / "_pool"
        pool_dir.mkdir(parents=True, exist_ok=True)
    else:
        pool_dir = Path(tempfile.mkdtemp(prefix="opencode-design-pool-"))

    try:
        brief_tmp = pool_dir / "brief.txt"
        brief_tmp.write_text(user_prompt, encoding="utf-8")
        cand_paths: list[str] = []
        cand_map: dict[str, dict[str, Any]] = {}
        for cid, cbp in candidates:
            cpath = pool_dir / f"{cid}.json"
            cpath.write_text(json.dumps(cbp, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
            cand_paths.append(str(cpath))
            cand_map[cid] = cbp

        rank_cmd = [
            *_tsx_cmd(),
            str(ROOT / "scripts" / "rank-variants.ts"),
            "--candidates",
            ",".join(cand_paths),
            "--brief",
            str(brief_tmp),
            "--variants",
            str(min(variants_k, len(candidates))),
            "--min-distance",
            str(args.min_distance),
            "--json",
        ]
        if args.prior_train is not None:
            rank_cmd.extend(["--prior-train", str(args.prior_train)])
        if args.strict_qa:
            rank_cmd.append("--strict-qa")
        if args.compile_out is not None:
            env_no_img = os.environ.get("DESIGN_NO_AUTO_IMAGES", "").strip().lower() in ("1", "true", "yes")
            want_auto_img = (
                bool(args.auto_images)
                if args.auto_images is not None
                else (bool(args.prompt) and args.assets is None and not env_no_img)
            )
            if want_auto_img and args.assets is None:
                auto_manifest = prepare_auto_images(
                    args.prompt or user_prompt,
                    brand_title,
                    category,
                    args.compile_out,
                    explicit_auto=bool(args.auto_images),
                    base_url_override=os.environ.get("DESIGN_IMAGE_BASE_URL"),
                )
                if auto_manifest is not None:
                    args.assets = auto_manifest
            rank_cmd.extend(["--out", str(args.compile_out)])
            _append_compile_flags(rank_cmd, args)
        elif args.domain:
            rank_cmd.extend(["--domain", args.domain])

        proc = subprocess.run(rank_cmd, cwd=str(ROOT), capture_output=True, text=True)
        if proc.returncode != 0:
            if proc.stderr:
                print(proc.stderr, file=sys.stderr)
            sys.exit(proc.returncode)
        rank_result = json.loads(proc.stdout)
        selected = rank_result.get("variants") or []
        if not selected:
            raise RuntimeError("rank-variants.ts returned no selected variants")

        winner_id = selected[0]["candidateId"]
        winner_bp = cand_map[winner_id]

        print(
            f"[design-generate] Ranked {len(candidates)} valid candidate(s) ({failed_count} rejected) -> picked {len(selected)} diverse variant(s):",
            file=sys.stderr,
        )
        for v in selected:
            ov = f"overrides={v['overrides']}" if v.get("overrides") else "0 overrides"
            failed_str = f": {','.join(v['qaFailedChecks'])}" if v.get("qaFailedChecks") else ""
            qa = f" · QA={'PASS' if v['qaPassed'] else 'FAIL'}({v['qaGates']}{failed_str})" if v.get("qaPassed") is not None else ""
            dist = f" · Δ#1={v['distanceFromTop1']:.2f}" if v["rank"] > 1 else ""
            print(
                f"  #{v['rank']} [{v['candidateId']}] {v['grammar']} · {v['displayFamily']}/{v['bodyFamily']} · "
                f"{v['surfaceMode']} · {v['heroStrategy']} · score={v['score']:+.2f} · {ov}{qa}{dist}",
                file=sys.stderr,
            )

        if args.out is not None:
            args.out.parent.mkdir(parents=True, exist_ok=True)
            args.out.write_text(json.dumps(winner_bp, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
            print(f"Saved #1 winning blueprint -> {args.out}", file=sys.stderr)
        elif args.compile_out is None:
            if variants_k == 1:
                print(json.dumps(winner_bp, indent=2, ensure_ascii=False))
            else:
                out_payload = [
                    {"rank": v["rank"], "candidateId": v["candidateId"], "score": v["score"], "blueprint": cand_map[v["candidateId"]]}
                    for v in selected
                ]
                print(json.dumps(out_payload, indent=2, ensure_ascii=False))

        if args.compile_out is not None:
            gallery_path = args.compile_out / "gallery.html"
            print(f"Gallery -> {gallery_path}", file=sys.stderr)
            print(f"Winner  -> {args.compile_out / 'index.html'}", file=sys.stderr)
            if args.react:
                print(f"React   -> {args.compile_out / 'react'} (and variant-1..{len(selected)}/react)", file=sys.stderr)
            if args.open:
                opened = open_in_browser(gallery_path)
                if not opened:
                    print(f"[design-generate] --open skipped (headless/no opener); open manually: {gallery_path}", file=sys.stderr)
    finally:
        if cleanup_pool and pool_dir.exists():
            shutil.rmtree(pool_dir, ignore_errors=True)


if __name__ == "__main__":
    main()
