import matplotlib.pyplot as plt
import numpy as np

import os
SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
FIG_DIR = os.path.join(SCRIPT_DIR, 'figures')
os.makedirs(FIG_DIR, exist_ok=True)

# Quiet, editorial chart styling matching the report palette.
# No in-chart titles: the LaTeX caption carries the message.
INK      = '#212930'
ACCENT   = '#16425B'
ACCENT_L = '#93A9BA'
GRAY     = '#AEB7BE'
GRAY_D   = '#7C8B96'
TERRA    = '#B4704F'
SLATE    = '#5B6670'
GRID     = '#E4E8EB'
EDGE     = '#C9CED4'

plt.rcParams.update({
    'font.family': 'sans-serif',
    'font.sans-serif': ['DejaVu Sans'],
    'font.size': 9.5,
    'text.color': INK,
    'axes.labelcolor': SLATE,
    'axes.edgecolor': EDGE,
    'axes.linewidth': 0.8,
    'axes.spines.top': False,
    'axes.spines.right': False,
    'xtick.color': SLATE,
    'ytick.color': SLATE,
    'xtick.labelsize': 9,
    'ytick.labelsize': 9,
    'grid.color': GRID,
    'grid.linewidth': 0.6,
    'figure.facecolor': 'white',
    'savefig.facecolor': 'white',
})

# ----------------------------------------------------
# Chart 1: Document Height Absolute Error (px)
# ----------------------------------------------------
fig, ax = plt.subplots(figsize=(7.5, 3.6), dpi=300)

methods = [
    'Direct Qwen\n(vision)',
    'Direct DeepSeek\n(vision)',
    'Ablation, no\nenvelope',
    'Ours, LLM\nhybrid',
    'Ours,\ndeterministic',
]
errors = [10903, 11128, 4200, 0, 0]
# Neutrals for baselines, the accent reserved for our system.
colors = [GRAY, GRAY, GRAY_D, ACCENT_L, ACCENT]

bars = ax.bar(methods, errors, color=colors, width=0.55)

ax.set_ylabel('Document height error (pixels)')
ax.set_yscale('symlog', linthresh=10)
ax.set_ylim(-1, 40000)
ax.grid(axis='y', zorder=0)
ax.set_axisbelow(True)

for bar, err in zip(bars, errors):
    cx = bar.get_x() + bar.get_width() / 2
    if err == 0:
        ax.annotate('0 px\n(exact invariance)',
                    xy=(cx, 0.5), xytext=(0, 14),
                    textcoords='offset points',
                    ha='center', va='bottom', fontsize=9,
                    color=ACCENT, fontweight='bold')
    else:
        ax.annotate(f'{err:,} px',
                    xy=(cx, bar.get_height()), xytext=(0, 4),
                    textcoords='offset points',
                    ha='center', va='bottom', fontsize=9, color=INK)

plt.tight_layout()
plt.savefig(os.path.join(FIG_DIR, 'chart_height_error.pdf'))
plt.savefig(os.path.join(FIG_DIR, 'chart_height_error.png'), dpi=300)
plt.close()

# ----------------------------------------------------
# Chart 2: Glyph Box Parity (GBPem) & Text Overflow
# ----------------------------------------------------
fig, ax1 = plt.subplots(figsize=(7, 3.5), dpi=300)

labels = [
    'Direct vision\n(Qwen / DeepSeek)',
    'Legacy arms\n(no font scaffold)',
    'Captured fonts\n+ metric clones',
    'Refreshed arms\n(+ tracking & case)',
]
gbp_em = [0.643, 0.740, 0.820, 0.859]
overflow = [8.5, 37.7, 24.6, 24.1]

x = np.arange(len(labels))
width = 0.34

ax2 = ax1.twinx()
ax2.spines['right'].set_visible(True)
ax2.spines['right'].set_color(EDGE)

rects1 = ax1.bar(x - width/2, gbp_em, width, label='Glyph box parity (higher is better)', color=ACCENT)
rects2 = ax2.bar(x + width/2, overflow, width, label='Layout overflow rate (lower is better)', color=TERRA)

ax1.set_ylabel('Typographic parity (GBP$_{em}$, 0–1)', color=ACCENT)
ax2.set_ylabel('Text overflow rate (%)', color=TERRA)
ax1.set_ylim(0.4, 1.0)
ax2.set_ylim(0, 50)
ax1.set_xticks(x)
ax1.set_xticklabels(labels, fontsize=9)
ax1.grid(axis='y', zorder=0)
ax1.set_axisbelow(True)

for r in rects1:
    h = r.get_height()
    ax1.annotate(f'{h:.3f}', xy=(r.get_x() + r.get_width()/2, h), xytext=(0, 3),
                 textcoords='offset points', ha='center', va='bottom',
                 fontsize=8.5, color=ACCENT)

for r in rects2:
    h = r.get_height()
    ax2.annotate(f'{h:.1f}%', xy=(r.get_x() + r.get_width()/2, h), xytext=(0, 3),
                 textcoords='offset points', ha='center', va='bottom',
                 fontsize=8.5, color=TERRA)

lines1, labels1 = ax1.get_legend_handles_labels()
lines2, labels2 = ax2.get_legend_handles_labels()
ax1.legend(lines1 + lines2, labels1 + labels2, loc='upper left',
           frameon=False, fontsize=8.5)

plt.tight_layout()
plt.savefig(os.path.join(FIG_DIR, 'chart_fonts_gbp.pdf'))
plt.savefig(os.path.join(FIG_DIR, 'chart_fonts_gbp.png'), dpi=300)
plt.close()

# ----------------------------------------------------
# Chart 3: Responsive Width Sweep Horizontal Spill Rate
# ----------------------------------------------------
fig, ax = plt.subplots(figsize=(6.5, 3.3), dpi=300)

breakpoints = ['Mobile (390 px)', 'Tablet (768 px)', 'Desktop (1024 px)']
det_spill = [79.8, 59.9, 46.1]
llm_spill = [64.0, 50.8, 41.6]

x = np.arange(len(breakpoints))
width = 0.32

r1 = ax.bar(x - width/2, det_spill, width, label='Deterministic lowering', color=ACCENT)
r2 = ax.bar(x + width/2, llm_spill, width, label='Neurosymbolic hybrid', color=ACCENT_L)

ax.set_ylabel('Horizontal spill rate (%)')
ax.set_xticks(x)
ax.set_xticklabels(breakpoints, fontsize=9)
ax.set_ylim(0, 100)
ax.grid(axis='y', zorder=0)
ax.set_axisbelow(True)

for r in r1:
    h = r.get_height()
    ax.annotate(f'{h:.1f}', xy=(r.get_x() + r.get_width()/2, h), xytext=(0, 3),
                textcoords='offset points', ha='center', va='bottom',
                fontsize=8.5, color=INK)

for r in r2:
    h = r.get_height()
    ax.annotate(f'{h:.1f}', xy=(r.get_x() + r.get_width()/2, h), xytext=(0, 3),
                textcoords='offset points', ha='center', va='bottom',
                fontsize=8.5, color=SLATE)

ax.legend(loc='upper right', frameon=False, fontsize=8.5)

plt.tight_layout()
plt.savefig(os.path.join(FIG_DIR, 'chart_width_sweep.pdf'))
plt.savefig(os.path.join(FIG_DIR, 'chart_width_sweep.png'), dpi=300)
plt.close()

print('Regenerated 3 charts in paper/figures/ with the report palette.')
