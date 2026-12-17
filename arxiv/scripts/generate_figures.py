#!/usr/bin/env python3
"""
Generate clean, publication-grade vector PDF figures for the arXiv preprint
directly from committed evaluation JSON artifacts.

Font hygiene: uses TrueType DejaVu Sans with pdf.fonttype=42 so that pdffonts
reports zero Type 3 fonts and zero font-type mismatch warnings on arXiv.
"""
from __future__ import annotations

import json
from pathlib import Path

import matplotlib.pyplot as plt
import numpy as np

ROOT = Path(__file__).resolve().parent.parent.parent
R3 = ROOT / "experiments" / "design-lora-03" / "results"
R31 = ROOT / "experiments" / "design-lora-03" / "results_v31"
FIG_DIR = ROOT / "arxiv" / "figures"
FIG_DIR.mkdir(parents=True, exist_ok=True)

# Restrained academic palette matching arxiv_preprint.sty
INK = "#1A202C"
ACCENT = "#1B436B"
ACCENT_MID = "#48749E"
ACCENT_LIGHT = "#CBD8E6"
SLATE = "#4A5568"
MUTED = "#94A3B8"
WARN = "#B4533C"
WARN_LIGHT = "#E6B8AD"
GRID = "#E2E8F0"
BAND = "#EBF2F7"

plt.rcParams.update({
    "font.family": "sans-serif",
    "font.sans-serif": ["DejaVu Sans"],
    "font.size": 7.8,
    "axes.titlesize": 8.2,
    "axes.labelsize": 7.8,
    "xtick.labelsize": 6.8,
    "ytick.labelsize": 7.0,
    "legend.fontsize": 6.6,
    "text.color": INK,
    "axes.labelcolor": INK,
    "axes.edgecolor": "#CBD5E0",
    "axes.linewidth": 0.7,
    "xtick.color": SLATE,
    "ytick.color": SLATE,
    "figure.facecolor": "white",
    "savefig.facecolor": "white",
    "pdf.fonttype": 42,
    "ps.fonttype": 42,
})


def style_ax(ax: plt.Axes) -> None:
    ax.spines["top"].set_visible(False)
    ax.spines["right"].set_visible(False)
    ax.yaxis.grid(True, linestyle=":", linewidth=0.55, color=GRID, zorder=0)
    ax.set_axisbelow(True)


def make_fig_goodhart_alignment() -> None:
    v3 = json.loads((R3 / "ablation_v3_eval.json").read_text(encoding="utf-8"))["summary"]
    v31 = json.loads((R31 / "ablation_v31_eval.json").read_text(encoding="utf-8"))["summary"]

    arms = [
        ("v1\n3B", v3["v1_dpo_3b"]),
        ("Base\n7B", v3["base_7b"]),
        ("v2\nOff.", v3["v2_dpo_offline_7b"]),
        ("v2 Onl.\n(GH)", v3["v2_dpo_online_7b"]),
        ("v3\nSFT", v3["v3_sft_7b"]),
        ("v3\nOff.", v3["v3_dpo_offline_7b"]),
        ("v3.1\nSFT", v31["v31_sft_brief_7b"]),
        ("v3.1\nDPO", v31["v31_dpo_brief_7b"]),
        ("Ref.\nv3.1", v31["ref_v31"]),
    ]

    labels = [a[0] for a in arms]
    agdiv_u = [a[1]["unconditional"]["antiGoodhartDiversityReward"] for a in arms]
    craft_c = [a[1]["conditionalValid"]["craftV1Full"] for a in arms]
    scale_m = [a[1]["meanScaleRatioCond"] for a in arms]
    x = np.arange(len(labels))

    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(6.5, 2.90), dpi=300)
    fig.subplots_adjust(left=0.075, right=0.985, top=0.86, bottom=0.18, wspace=0.25)

    # Panel (a): Proxy craft-v1 vs bounded AntiGoodhartDiv
    w = 0.36
    gh_idx = labels.index("v2 Onl.\n(GH)")
    c_ag = [WARN if i == gh_idx else ACCENT for i in range(len(labels))]
    c_v1 = [WARN_LIGHT if i == gh_idx else ACCENT_LIGHT for i in range(len(labels))]
    ax1.bar(x - w / 2, craft_c, width=w, color=c_v1, edgecolor=SLATE, linewidth=0.55, label="craft-v1 (Cond. proxy)")
    b2 = ax1.bar(x + w / 2, agdiv_u, width=w, color=c_ag, edgecolor=INK, linewidth=0.55, label="AGDiv (Uncond. bounded)")

    ref_v1 = v31["ref_v31"]["conditionalValid"]["craftV1Full"]
    ax1.axhline(ref_v1, color=MUTED, linestyle="--", linewidth=0.75, zorder=1, label=f"Ref. craft-v1 ({ref_v1:.2f})")

    ax1.annotate(
        "1.59x ref proxy",
        xy=(gh_idx - w / 2 - 0.13, craft_c[gh_idx] + 0.055),
        xytext=(gh_idx - 1.55, 1.04),
        fontsize=6.2,
        fontweight="bold",
        color=WARN,
        ha="center",
        va="center",
        arrowprops=dict(arrowstyle="->", color=WARN, lw=0.75, shrinkA=2, shrinkB=2),
    )
    # Nine bar groups leave no room for free-standing annotations, so the "0% QA" flag rides on the
    # v1 3B value label and the GH arm's two values are printed inside their bars.
    for idx, (bar, val) in enumerate(zip(b2, agdiv_u)):
        label = f"{val:.2f}" + ("\n(0% QA)" if idx == 0 else "")
        ax1.text(
            bar.get_x() + bar.get_width() / 2,
            val + 0.012,
            label,
            ha="center",
            va="bottom",
            fontsize=5.2 if idx == 0 else 5.8,
            fontweight="bold",
            color=WARN if idx == gh_idx else INK,
            linespacing=1.05,
        )
    ax1.text(
        b2[gh_idx].get_x() - w / 2 - 0.02,
        craft_c[gh_idx] + 0.012,
        f"{craft_c[gh_idx]:.2f}",
        ha="right",
        va="bottom",
        fontsize=5.8,
        fontweight="bold",
        color=WARN,
    )
    ax1.set_title("(a) Proxy Overoptimization vs. Bounded Objective", pad=16, fontweight="bold")
    ax1.set_ylabel("Score (0–1)")
    ax1.set_xticks(x)
    ax1.set_xticklabels(labels, fontsize=6.6)
    ax1.set_ylim(0, 1.22)
    ax1.set_xlim(-0.85, len(labels) - 0.42)
    ax1.set_yticks([0.0, 0.2, 0.4, 0.6, 0.8, 1.0])
    style_ax(ax1)
    ax1.legend(frameon=False, loc="lower center", bbox_to_anchor=(0.5, 1.005), ncol=3, fontsize=5.6, columnspacing=0.9, handlelength=1.1, borderpad=0.2)

    # Panel (b): Display-to-body scale ratio discipline
    ax2.axhspan(4.0, 8.2, color=BAND, zorder=0, label="Disciplined band (4.0–8.2x)")
    ax2.axhline(4.0, color=ACCENT_MID, linestyle="--", linewidth=0.65, zorder=1)
    ax2.axhline(8.2, color=ACCENT_MID, linestyle="--", linewidth=0.65, zorder=1)

    bar_colors = [WARN if s > 8.5 else (MUTED if s < 4.0 else ACCENT) for s in scale_m]
    bars_s = ax2.bar(x, scale_m, width=0.52, color=bar_colors, edgecolor=INK, linewidth=0.55, zorder=2)
    for i, (bar, val) in enumerate(zip(bars_s, scale_m)):
        col = WARN if val > 8.5 else INK
        ax2.text(
            bar.get_x() + bar.get_width() / 2,
            val + 0.26,
            f"{val:.1f}x",
            ha="center",
            va="bottom",
            fontsize=6.3,
            fontweight="bold" if scale_m[i] >= 6.5 else "normal",
            color=col,
        )
    ax2.annotate(
        "0% in-band\n(20/20 Gloock)",
        xy=(gh_idx + 0.28, 11.2),
        xytext=(gh_idx + 2.1, 11.2),
        fontsize=6.2,
        fontweight="bold",
        color=WARN,
        ha="center",
        va="center",
        arrowprops=dict(arrowstyle="->", color=WARN, lw=0.75, shrinkA=2, shrinkB=2),
    )
    ax2.set_title("(b) Display-to-Body Scale Ratio", pad=7, fontweight="bold")
    ax2.set_ylabel("Mean Scale Ratio (x)")
    ax2.set_xticks(x)
    ax2.set_xticklabels(labels, fontsize=6.6)
    ax2.set_ylim(0, 14.0)
    ax2.set_yticks([0, 2, 4, 6, 8, 10, 12])
    style_ax(ax2)
    ax2.legend(frameon=False, loc="upper left", fontsize=6.3)

    out = FIG_DIR / "fig_goodhart_alignment.pdf"
    fig.savefig(out)
    plt.close(fig)
    print(f"Wrote {out}")


def make_fig_compiler_diversity() -> None:
    div = json.loads((R31 / "diversity_tahap_a.json").read_text(encoding="utf-8"))
    arms_by_tag = {a["tag"]: a for a in div["arms"]}
    attr = json.loads((R31 / "craft_attribution.json").read_text(encoding="utf-8"))["arms"]["v31_dpo_brief"]

    panel_a_spec = [
        ("v3.1 DPO\nBrief", "v31_dpo_legacy", "v31_dpo_grammar"),
        ("v3.1 SFT\nBrief", "v31_sft_legacy", "v31_sft_grammar"),
        ("v3.1 DPO\nUpgrade", "v31_upgrade_legacy", "v31_upgrade_grammar"),
        ("v3 DPO\nOffline", "v3_legacy", "v3_grammar"),
        ("Hash\nRef.", "ref_legacy", "ref_grammar"),
    ]
    a_labels = [p[0] for p in panel_a_spec]
    a_legacy = [arms_by_tag[p[1]]["pixel"]["heroDino"]["meanPairwiseDistance"] for p in panel_a_spec]
    a_grammar = [arms_by_tag[p[2]]["pixel"]["heroDino"]["meanPairwiseDistance"] for p in panel_a_spec]
    ref_legacy_ceiling = arms_by_tag["ref_legacy"]["pixel"]["heroDino"]["meanPairwiseDistance"]

    feats = attr["featuresDown"] + attr["featuresUp"]
    feats_sorted = sorted(feats, key=lambda r: r["dContribution"])
    f_names = [f["feature"] for f in feats_sorted]
    f_vals = [f["dContribution"] for f in feats_sorted]

    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(6.5, 2.95), dpi=300, gridspec_kw={"width_ratios": [1.14, 1.0]})
    fig.subplots_adjust(left=0.08, right=0.975, top=0.86, bottom=0.19, wspace=0.52)

    # Panel (a)
    x = np.arange(len(a_labels))
    w = 0.36
    ax1.bar(
        x - w / 2,
        a_legacy,
        width=w,
        color="#DCE4EC",
        edgecolor=SLATE,
        linewidth=0.55,
        hatch="///",
        label="Legacy Compiler",
    )
    bars_g = ax1.bar(
        x + w / 2,
        a_grammar,
        width=w,
        color=ACCENT,
        edgecolor=INK,
        linewidth=0.55,
        label="Grammar Compiler (default)",
    )
    ax1.axhline(
        ref_legacy_ceiling,
        color=SLATE,
        linestyle="--",
        linewidth=0.8,
        zorder=1,
        label=f"Legacy Ref. ({ref_legacy_ceiling:.3f})",
    )
    for b, lg, gr in zip(bars_g, a_legacy, a_grammar):
        gain = 100.0 * (gr - lg) / lg
        ax1.text(
            b.get_x() + b.get_width() / 2,
            gr + 0.008,
            f"+{gain:.0f}%",
            ha="center",
            va="bottom",
            fontsize=6.3,
            fontweight="bold",
            color=INK,
        )
    ax1.set_title("(a) Identical-Weight Compiler Diversity Gain", pad=7, fontweight="bold")
    ax1.set_ylabel("DINOv2 Hero Mean Distance")
    ax1.set_xticks(x)
    ax1.set_xticklabels(a_labels, fontsize=6.5)
    ax1.set_ylim(0, 0.46)
    ax1.set_yticks([0.0, 0.1, 0.2, 0.3, 0.4])
    style_ax(ax1)
    ax1.legend(frameon=False, loc="upper left", ncol=2, columnspacing=0.9, handlelength=1.4, fontsize=6.0)

    # Panel (b): Feature attribution of craft-v1 editorial bias
    y = np.arange(len(f_names))
    cols = [WARN if v < 0 else ACCENT for v in f_vals]
    bars_f = ax2.barh(y, f_vals, height=0.62, color=cols, edgecolor=INK, linewidth=0.45, zorder=2)
    ax2.axvline(0.0, color=INK, linewidth=0.75, zorder=3)
    for bar, val in zip(bars_f, f_vals):
        ha = "right" if val < 0 else "left"
        dx = -0.009 if val < 0 else 0.009
        ax2.text(
            val + dx,
            bar.get_y() + bar.get_height() / 2,
            f"{val:+.3f}",
            ha=ha,
            va="center",
            fontsize=6.0,
            color=WARN if val < 0 else ACCENT,
            fontweight="bold" if abs(val) >= 0.10 else "normal",
        )
    ax2.set_title("(b) craft-v1 Feature Shift (v3.1 Brief)", pad=7, fontweight="bold")
    ax2.set_xlabel("Logit Contribution Shift (Grammar - Legacy)")
    ax2.set_yticks(y)
    ax2.set_yticklabels(f_names, fontsize=6.3)
    ax2.set_xlim(-0.34, 0.155)
    ax2.spines["top"].set_visible(False)
    ax2.spines["right"].set_visible(False)
    ax2.xaxis.grid(True, linestyle=":", linewidth=0.55, color=GRID, zorder=0)
    ax2.set_axisbelow(True)

    out = FIG_DIR / "fig_compiler_diversity.pdf"
    fig.savefig(out)
    plt.close(fig)
    print(f"Wrote {out}")


def make_fig_brieffit_inference() -> None:
    bf = json.loads((R31 / "rank_brief_fit_pcb.json").read_text(encoding="utf-8"))
    health = bf["health"]
    sel = bf["selectionSummary"]

    panel_a_spec = [
        ("Greedy\n(T=0)", "greedy (T=0)"),
        ("Anti-G.\n(Craft)", "anti-Goodhart"),
        ("designFit\n(Prior)", "designFit"),
        ("Brief-Fit\n(Pure)", "brief-fit (pure)"),
        ("Brief-Fit\n+ AG", "brief-fit + AG"),
        ("Hash\nRef.", "reference"),
    ]
    a_labels = [p[0] for p in panel_a_spec]
    a_dist = [health[p[1]]["bpMeanDist"] for p in panel_a_spec]
    a_gloock = []
    for _, key in panel_a_spec:
        n_s, d_s = health[key]["gloockPicks"].split("/")
        a_gloock.append(100.0 * float(n_s) / float(d_s))

    panel_b_spec = [
        ("Greedy", "greedy", "greedy (T=0)"),
        ("Random", "random", None),
        ("Anti-G.", "anti-Goodhart", "anti-Goodhart"),
        ("gramFit", "grammarFit", "grammarFit"),
        ("BF", "brief-fit (pure)", "brief-fit (pure)"),
        ("BF+AG", "brief-fit + AG", "brief-fit + AG"),
    ]
    b_labels = [p[0] for p in panel_b_spec]
    b_no_ov = [100.0 * sel["no font override"][p[1]] for p in panel_b_spec]
    b_twins_pct = []
    for _, _, hkey in panel_b_spec:
        if hkey is None:
            b_twins_pct.append(np.nan)
        else:
            n_s, d_s = health[hkey]["bpTwins"].split("/")
            b_twins_pct.append(100.0 * float(n_s) / float(d_s))

    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(7.1, 2.95), dpi=300)
    fig.subplots_adjust(left=0.072, right=0.985, top=0.85, bottom=0.20, wspace=0.28)

    # Panel (a)
    x1 = np.arange(len(a_labels))
    colors_a = [WARN_LIGHT, MUTED, ACCENT_LIGHT, ACCENT, ACCENT_MID, "#F1F5F9"]
    hatches_a = ["", "", "", "", "", "///"]
    bars_a = ax1.bar(x1, a_dist, width=0.56, color=colors_a, edgecolor=INK, linewidth=0.55, zorder=2)
    for bar, h in zip(bars_a, hatches_a):
        if h:
            bar.set_hatch(h)
    for idx, (bar, dist, gpct) in enumerate(zip(bars_a, a_dist, a_gloock)):
        ax1.text(
            bar.get_x() + bar.get_width() / 2,
            dist + 0.013,
            f"{dist:.3f}\n({gpct:.0f}% Gl.)",
            ha="center",
            va="bottom",
            fontsize=5.8,
            fontweight="bold" if idx in (4, 5) else "normal",
            color=WARN if idx == 0 else INK,
            linespacing=1.08,
        )
    ax1.set_title("(a) Blueprint Diversity & Gloock Share", pad=7, fontweight="bold")
    ax1.set_ylabel("Mean Blueprint Distance (bpDist)")
    ax1.set_xticks(x1)
    ax1.set_xticklabels(a_labels, fontsize=6.2, rotation=14, ha="right", rotation_mode="anchor")
    ax1.set_ylim(0, 0.61)
    style_ax(ax1)

    # Panel (b)
    x2 = np.arange(len(b_labels))
    w = 0.36
    b_ov = ax2.bar(
        x2 - w / 2,
        b_no_ov,
        width=w,
        color=ACCENT,
        edgecolor=INK,
        linewidth=0.55,
        label="Override-Free Compile (%)",
        zorder=2,
    )
    tw_vals = [0.0 if np.isnan(v) else v for v in b_twins_pct]
    b_tw = ax2.bar(
        x2 + w / 2,
        tw_vals,
        width=w,
        color=WARN,
        edgecolor=INK,
        linewidth=0.55,
        label="Blueprint Twin Pairs (%)",
        zorder=2,
    )
    b_tw[1].set_alpha(0.0)
    b_tw[1].set_linewidth(0.0)

    for bar, val in zip(b_ov, b_no_ov):
        ax2.text(
            bar.get_x() + bar.get_width() / 2,
            val + 2.0,
            f"{val:.1f}%",
            ha="center",
            va="bottom",
            fontsize=6.0,
            fontweight="bold" if val >= 95.0 else "normal",
            color=ACCENT,
        )

    # Twin labels go INSIDE their own bar: these bars are the narrowest element in the figure and a
    # label above them is wider than the gap to the blue bar, which is what produced the clipped
    # "3.8%"/"1.0%" artefacts. The 17.4% bar is tall enough for white text; the small ones are
    # annotated above-right in the free space beyond the bar, not over the blue fill.
    for idx, (bar, val) in enumerate(zip(b_tw, b_twins_pct)):
        if np.isnan(val):
            continue
        if val >= 8.0:
            ax2.text(
                bar.get_x() + bar.get_width() / 2,
                val * 0.5,
                f"{val:.1f}%",
                ha="center",
                va="center",
                fontsize=4.6,
                fontweight="bold",
                color="white",
                zorder=4,
            )
        else:
            ax2.annotate(
                f"{val:.1f}%",
                xy=(bar.get_x() + bar.get_width() / 2, val + 0.4),
                xytext=(bar.get_x() + bar.get_width() / 2 + 0.24, 13.0),
                ha="left",
                va="center",
                fontsize=5.2,
                fontweight="bold",
                color=WARN,
                arrowprops=dict(arrowstyle="-", color=WARN, lw=0.45, shrinkA=0, shrinkB=0),
            )

    ax2.set_title("(b) Override-Free Compile vs. Twin Rate", pad=7, fontweight="bold")
    ax2.set_ylabel("Percentage (%)")
    ax2.set_xticks(x2)
    ax2.set_xticklabels(b_labels, fontsize=6.4)
    ax2.set_ylim(0, 132)
    ax2.set_yticks([0, 20, 40, 60, 80, 100])
    ax2.set_xlim(-0.62, len(b_labels) - 0.12)
    style_ax(ax2)
    ax2.legend(frameon=False, loc="upper left", fontsize=6.0, handlelength=1.4, borderaxespad=0.2)

    out = FIG_DIR / "fig_brieffit_inference.pdf"
    fig.savefig(out)
    plt.close(fig)
    print(f"Wrote {out}")


def main() -> None:
    make_fig_goodhart_alignment()
    make_fig_compiler_diversity()
    make_fig_brieffit_inference()


if __name__ == "__main__":
    main()
