#!/usr/bin/env python3
"""Generate publication-grade IEEE vector figure from audited Design-Intent JSON artifacts."""
from __future__ import annotations

import json
from pathlib import Path
import matplotlib.pyplot as plt
import numpy as np

ROOT = Path(__file__).resolve().parent.parent
R31 = ROOT / "experiments" / "design-lora-03" / "results_v31"
OUT_PDF = ROOT / "paper" / "figures" / "fig_zero_retrain.pdf"
OUT_PNG = ROOT / "paper" / "figures" / "fig_zero_retrain.png"


def main() -> None:
    div = json.loads((R31 / "diversity_tahap_a.json").read_text(encoding="utf-8"))
    arms_by_tag = {a["tag"]: a for a in div["arms"]}
    bf = json.loads((R31 / "rank_brief_fit_pcb.json").read_text(encoding="utf-8"))

    # Panel (a) data: identical blueprints, legacy vs grammar compiler (DINOv2 Hero Mean Distance)
    panel_a_spec = [
        ("v3.1 DPO\nBrief", "v31_dpo_legacy", "v31_dpo_grammar"),
        ("v3.1 SFT\nBrief", "v31_sft_legacy", "v31_sft_grammar"),
        ("v3.1 DPO\nUpgrade", "v31_upgrade_legacy", "v31_upgrade_grammar"),
        ("v3 DPO\nOffline", "v3_legacy", "v3_grammar"),
        ("Curated\nRef.", "ref_legacy", "ref_grammar"),
    ]
    a_labels = [x[0] for x in panel_a_spec]
    a_legacy = [arms_by_tag[x[1]]["pixel"]["heroDino"]["meanPairwiseDistance"] for x in panel_a_spec]
    a_grammar = [arms_by_tag[x[2]]["pixel"]["heroDino"]["meanPairwiseDistance"] for x in panel_a_spec]
    ref_legacy_ceiling = arms_by_tag["ref_legacy"]["pixel"]["heroDino"]["meanPairwiseDistance"]

    # Panel (b) data: inference-time selection over v3.1 K=4, T=0.7 pools (Blueprint Distance + Gloock %)
    health = bf["health"]
    panel_b_spec = [
        ("Greedy\n(T=0)", "greedy (T=0)"),
        ("Anti-G.\n(Craft)", "anti-Goodhart"),
        ("Brief-Fit\n(Pure)", "brief-fit (pure)"),
        ("Brief-Fit\n+ AG", "brief-fit + AG"),
        ("Curated\nRef.", "reference"),
    ]
    b_labels = [x[0] for x in panel_b_spec]
    b_dist = [health[x[1]]["bpMeanDist"] for x in panel_b_spec]
    b_gloock_pct = []
    for _, key in panel_b_spec:
        num_s, den_s = health[key]["gloockPicks"].split("/")
        b_gloock_pct.append(100.0 * float(num_s) / float(den_s))

    plt.rcParams.update({
        "font.family": "serif",
        "font.serif": ["Nimbus Roman", "Times New Roman", "DejaVu Serif"],
        "font.size": 8.0,
        "axes.titlesize": 8.5,
        "axes.labelsize": 8.0,
        "xtick.labelsize": 7.2,
        "ytick.labelsize": 7.2,
        "legend.fontsize": 7.2,
        "axes.linewidth": 0.65,
        "pdf.fonttype": 42,
        "ps.fonttype": 42,
    })

    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(7.16, 2.38), dpi=300)
    fig.subplots_adjust(left=0.075, right=0.985, top=0.86, bottom=0.22, wspace=0.26)

    # --- Panel (a) ---
    x = np.arange(len(a_labels))
    w = 0.36
    bars_l = ax1.bar(
        x - w / 2, a_legacy, width=w, color="#D8DEE9", edgecolor="#334155",
        linewidth=0.6, hatch="///", label="Legacy Compiler"
    )
    bars_g = ax1.bar(
        x + w / 2, a_grammar, width=w, color="#1F3A5F", edgecolor="#0F172A",
        linewidth=0.6, label="Grammar Compiler (default)"
    )
    ax1.axhline(
        ref_legacy_ceiling, color="#475569", linestyle="--", linewidth=0.8, zorder=1,
        label=f"Legacy Ref. ({ref_legacy_ceiling:.3f})"
    )
    for b, lg, gr in zip(bars_g, a_legacy, a_grammar):
        gain = 100.0 * (gr - lg) / lg
        ax1.text(
            b.get_x() + b.get_width() / 2, gr + 0.008, f"+{gain:.0f}%",
            ha="center", va="bottom", fontsize=6.6, fontweight="bold", color="#0F172A"
        )
    ax1.set_title("(a) Compositional Compiler Gain (Identical Weights)", pad=7, fontweight="bold")
    ax1.set_ylabel("DINOv2 Hero Mean Distance")
    ax1.set_xticks(x)
    ax1.set_xticklabels(a_labels)
    ax1.set_ylim(0, 0.42)
    ax1.yaxis.grid(True, linestyle=":", linewidth=0.5, color="#CBD5E1", zorder=0)
    ax1.set_axisbelow(True)
    ax1.spines["top"].set_visible(False)
    ax1.spines["right"].set_visible(False)
    ax1.legend(frameon=False, loc="upper left", ncol=2, handlelength=1.4, columnspacing=0.8, fontsize=6.6)

    # --- Panel (b) ---
    x2 = np.arange(len(b_labels))
    colors_b = ["#CBD5E1", "#94A3B8", "#1F3A5F", "#335C81", "#F1F5F9"]
    hatches_b = ["", "", "", "", "///"]
    bars_b = ax2.bar(
        x2, b_dist, width=0.54, color=colors_b, edgecolor="#0F172A", linewidth=0.6
    )
    for bar, h in zip(bars_b, hatches_b):
        if h:
            bar.set_hatch(h)

    for idx, (bar, dist, gpct) in enumerate(zip(bars_b, b_dist, b_gloock_pct)):
        lbl = f"{dist:.3f}\n({gpct:.0f}% Gl.)"
        weight = "bold" if idx in (2, 3) else "normal"
        ax2.text(
            bar.get_x() + bar.get_width() / 2, dist + 0.012, lbl,
            ha="center", va="bottom", fontsize=6.6, fontweight=weight, color="#0F172A",
            linespacing=1.12
        )
    ax2.set_title("(b) Inference-Time Ranking (v3.1, K=4, T=0.7)", pad=7, fontweight="bold")
    ax2.set_ylabel("Mean Blueprint Distance (bpDist)")
    ax2.set_xticks(x2)
    ax2.set_xticklabels(b_labels)
    ax2.set_ylim(0, 0.59)
    ax2.yaxis.grid(True, linestyle=":", linewidth=0.5, color="#CBD5E1", zorder=0)
    ax2.set_axisbelow(True)
    ax2.spines["top"].set_visible(False)
    ax2.spines["right"].set_visible(False)

    OUT_PDF.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(OUT_PDF)
    fig.savefig(OUT_PNG, dpi=200)
    print(f"Wrote {OUT_PDF} and {OUT_PNG}")


if __name__ == "__main__":
    main()
