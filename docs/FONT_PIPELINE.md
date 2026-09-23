# Fase 4.5 — Autonomous Font Capture, Scaffolding & Glyph Box Parity

Operational reference for the font/typography layer added on top of the Bench-93
pipeline. All numbers below are produced by the artifacts in this repository.

## 1. Dataset (sweep results)

| metric | value |
|---|---|
| benchmark targets | 93 (91 reachable; `quinta-d-amalia`, `the-last-tango` unreachable) |
| sites with >=1 captured webfont binary | **84/93 (90.3%)** — 92.3% of the reachable cohort |
| captured font files | 627 entries across 84 manifests |
| total font payload | 25.84 MB |
| sites with readable CSSOM `@font-face` mappings | 80/93 (2,411 rules) |
| sites with reference glyph-run widths (`textWidths`) | **91/93 (97.8%)**, 9,055 single-line keys |
| sites with Canvas2D font metrics (fallback insurance) | measured for every sweep that rendered text |
| sites without a downloadable binary (metric-clone arm) | `cartier-le-choeur-des-pierres`, `font-widget`, `four-chapter-portfolio`, `matt-jinn`, `photiu-ai`, `rewords-ai`, `vanmotion` |

Artifacts per site: `runs/bench/{slug}/assets/manifest.json` (`fonts[]`,
`fontMetrics`, `textWidths`), binaries in `runs/bench/{slug}/assets/fonts/`.
Cohort summary: `runs/bench/_font-sweep-summary.json`.

## 2. Commands

```bash
# fast sweep: binaries + Canvas2D metrics + reference glyph widths
node scripts/sweep-fonts-91.mjs --workers 5

# refresh only the reference glyph widths (no re-download)
node scripts/sweep-fonts-91.mjs --mode text-widths --workers 5

# re-derive family/weight/style after heuristic changes (no re-download)
node scripts/repair-font-meta.mjs

# rebuild deterministic specs + components (theme binding + fonts.css)
node scripts/bench93.mjs --phase build --methods det

# isolated full evaluation (fonts on) -> runs/eval-fonts
EVAL_OUT_DIR=runs/eval-fonts BENCH93_SHARD_OFFSET=4 \
  node scripts/bench93.mjs --phase eval --methods det

# paired font ablation (16-site subset, off arm)
EVAL_OUT_DIR=runs/eval-fonts \
  node scripts/ablation-fonts.mjs --variants-file runs/eval/ablation-arms.json \
    --font-mode off --text-widths-only --aggregate

# rebuild summaries from (patched) reports, then aggregate det+llm
EVAL_OUT_DIR=runs/eval-fonts node scripts/bench93.mjs --phase summarize --methods det,llm
EVAL_OUT_DIR=runs/eval-fonts node scripts/bench93.mjs --phase aggregate

# offline GBP recomputation for a stored arm (no browser re-run)
npx tsx src/eval/recompute-gbp.ts --eval-dir runs/eval-fonts --suffix -det --font-mode on
npx tsx src/eval/recompute-gbp.ts --eval-dir runs/eval-fonts --suffix -det --font-mode off
```

Candidate artifacts are written per arm: `{evalDir}/{slug}/candidate{suffix}[-nofonts]/`,
so det/llm and font-on/off runs never overwrite each other's traces.

## 3. What the compiler emits (`src/compiler/font-scaffold.ts`)

1. `@font-face` per captured binary, bound to the ST-DIR theme family
   (display/body) by normalised family matching, with inferred
   `font-weight`/`font-style` and `font-display: swap`.
2. A **metric-clone fallback** for theme families with no binary:

   ```css
   @font-face {
     font-family: 'Brilliant Cut Pro';
     src: local('Arial'), local('Helvetica Neue'), local('system-ui');
     size-adjust: 94.2%;
     ascent-override: 96.1%;
     descent-override: 22.4%;
     font-display: swap;
   }
   ```

   `size-adjust = w_target / w_fallback`, `*-override = ratio / size-adjust`,
   all measured in-page with Canvas2D `TextMetrics` during the sweep.
3. Unmatched captured families are additionally served under their inferred
   names, so LLM specs naming them still resolve.

Generated artifacts are self-contained: `src/generated/{slug}-{det,llm}/fonts.css`
plus `assets/fonts/*.woff2`. The evaluator scaffolds into
`playground/public/fonts` + `playground/src/fonts.css` at eval time.

## 4. Prompt enrichment (Tahap 4)

`src/agent/export-prompt.ts` injects the captured families alongside the trace:

```
Target authentic web fonts detected: ["Figtree"] (dominant CSS family: "Figtree").
Align theme.typography.displayFamily and bodyFamily to these families.
```

and the system prompt requires authentic families over generic stacks.

## 5. Glyph Box Parity (GBP, Tahap 5)

Per-text glyph-run widths (`Range.getBoundingClientRect` over direct text nodes)
are captured on the reference side (`textWidths` in the manifest, sweep time) and
on the candidate side during evaluation. Keys are `"<fontSizePx>|<text>"`, so the
same string is only paired at the same rendered size; duplicates collapse by
median per side. Matching is by key, not DOM id, so GBP is independent of the
id-mapping used by the kinematic metrics.

```
GBP   = mean_i max(0, 1 - |w_rendered,i - w_reference,i| / w_reference,i)   # size-aware
GBPem = mean_i max(0, 1 - |(w/fs)_rendered - (w/fs)_reference| / (w/fs)_reference)  # em-normalised
```

`GBPem` isolates font-metric fidelity from layout/size choices and therefore pairs
more texts; both are reported with sample counts and coverage. Reports include
`gbp`, `gbpSamples/Matches/Coverage`, `gbpMeanAbsErrPx`, `gbpWorst[]`,
`gbpEm`, `gbpEmSamples/Matches/Coverage`, `gbpEmWorst[]`, `fonts`,
`fontsFallback`, `textOverflowRate`. Aggregation table:
`runs/eval-fonts/bench93-aggregation.md`; paired ablation:
`runs/eval-fonts/ablation-fonts.md`.

## 6. Known limitations

- Opaque/CORS-blocked font responses are captured as metric clones, not
  binaries; sites whose metrics also fail are reported without a fallback.
- `textWidths` pairs text by content: duplicated strings (e.g. repeated CTA
  labels) are median-collapsed per page, which is reported through sample counts.
- Static font files with no weight token in their URL stay declared as
  `font-weight: 100 900` (safe superset); only numeric/named tokens narrow it.
- GBP covers single-line glyph runs only; multi-line runs measure their union
  box (a layout artifact) and are skipped on both sides.
- Letter-spacing and text-transform are captured per element since Fase 4.6
  (`style.ls` in px, `style.tt` in upper/lower/cap) and emitted as
  `tracking-[…em]` / `uppercase`-family utilities; the residual mismatch is
  font-metric (see §8).

## 7. Measured results (runs/eval-fonts, 2026-09-23)

| arm | n | GBP | GBP median | GBP keys | GBP cov | GBPem | GBPAll | overflow | fonts/variant |
|---|---|---|---|---|---|---|---|---|---|
| deterministic (with fonts) | 91 | 0.768 | 0.931 | 872 | 0.645 | 0.784 | 0.624 (9,017 keys) | 29.61% | 6.73 |
| LLM hybrid (with fonts) | 91 | 0.814 | 0.946 | 872 | 0.627 | 0.825 | 0.662 (9,017 keys) | 29.93% | 6.76 |

Kinematics are unaffected: KVF 0.977 both arms (30,512 / 30,562 samples),
RCI 0.988 / 0.990, deterministic docH 0px (all 91), LLM docH mean 6px (max 540px).

**Paired font ablation (16 sites, 146 shared text runs):**

| arm | GBP | GBPem | overflow |
|---|---|---|---|
| without scaffold | 0.639 | 0.740 | 37.72% (129/342) |
| with scaffold | 0.719 | **0.820** | **24.56%** (84/342) |

Paired em-GBP delta **+0.080** (7 wins / 4 ties / 2 losses); largest gain
`11-mois-sans-toi-t` (+0.569), `nothing-on-purpose` (+0.342), `numa` (+0.080).
Full per-site table: `runs/eval-fonts/ablation-fonts.md`.

## 8. Fase 4.6 additions — tracking/transform capture, width sweeps, refreshed cohort

The Fase 4.5 sweep measured *reference* glyph widths but the probe never recorded
`letter-spacing` / `text-transform`, so candidate glyph runs were untracked and
`innerText`-baked case differences broke key pairing. Fase 4.6 closes both:

1. **Capture** — `computedStyles.letterSpacing` / `textTransform` are pruned into
   the trace as `style.ls` (px) / `style.tt` (`upper|lower|cap`), and
   `build-stdir` converts px → em so tracking scales with the fluid clamp.
   `mapTypography` emits `tracking-[{em}em]` and the matching case utility;
   `mergeSpecs` merges sensor typography as a superset so the LLM arm inherits
   tracking without re-extraction.
2. **Pairing** — GBP/GBPem match case-insensitively (reference keys use raw
   text-node values; the trace carries text-transform-applied case) and the
   primary reference set is folded the same way. Duplicate folded keys collapse
   by median per side.
3. **Refreshed cohort** — `runs/bench2` re-probes the cohort with the new pruner
   (86/93 traces; 63 sites carry letter-spacing, 45 carry text-transform) while
   reusing Fase 4.5 `fontMetrics`/`textWidths` and LLM raws via `--phase sync-refs`.
4. **Responsive width sweep** — the evaluator now reports `rciWidths`
   (`computeRCI` over W ∈ {390, 768, 1024}px) plus per-breakpoint horizontal spill
   `overflowByWidth.<W>.rate`.
5. **3D assets** — the probe sniffer captured 26 `.glb` models across 6 sites;
   `npm run r3f:proof` renders one live in React Three Fiber (`docs/R3F_PROOF.md`).

```bash
# refreshed cohort: re-probe with tracking capture, reuse Fase 4.5 references
BENCH93_OUT_BASE=runs/bench2 BENCH93_REF_BASE=runs/bench \
  node scripts/bench93.mjs --phase probe --shards 8
BENCH93_OUT_BASE=runs/bench2 BENCH93_REF_BASE=runs/bench \
  node scripts/bench93.mjs --phase sync-refs
BENCH93_OUT_BASE=runs/bench2 BENCH93_REF_BASE=runs/bench \
  node scripts/bench93.mjs --phase build --gen-suffix 2 --methods det,llm

# evaluate refreshed (+2) and legacy arms with the same instrument
EVAL_OUT_DIR=runs/eval-v2 BENCH93_OUT_BASE=runs/bench2 BENCH93_REF_BASE=runs/bench \
  node scripts/bench93.mjs --phase eval --shards 4 --gen-suffix 2 --spec-dir runs/bench2
EVAL_OUT_DIR=runs/eval-v2 node scripts/bench93.mjs --phase eval --shards 4 --spec-dir runs/bench

# direct-to-JSX vision baseline (see docs/DIRECT_BASELINE.md)
node scripts/build-check-direct.mjs
EVAL_OUT_DIR=runs/eval-direct node scripts/bench93.mjs --phase eval --arm-suffix -direct-qwen --shards 4
EVAL_OUT_DIR=runs/eval-direct node scripts/bench93.mjs --phase eval --arm-suffix -direct-ds --shards 4

# analysis tables + living proof
node scripts/analyze-fase46.mjs
node scripts/static-kvf-floor.mjs --only $(python3 -c "import json;print(','.join(json.load(open('runs/eval/ablation-arms.json'))['variants']))")
npm run r3f:proof
```

Measured Fase 4.6 results are aggregated in `runs/eval-v2/fase46-report.md` and
reported in `docs/PAPER_DRAFT.md` §4.6.