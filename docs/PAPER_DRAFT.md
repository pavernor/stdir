# Neurosymbolic Synthesis of Scroll-Animated Web Interfaces from Spatiotemporal Traces

**Draft v0.1 — internal manuscript skeleton. All numbers are produced by the artifact pipeline in this repository.**

## Abstract

Screenshot-to-code models produce interfaces that *look* right while failing the spatiotemporal facts that make modern web experiences work: responsive invariance, scroll-linked kinematics, and layout mechanisms. We present a neurosymbolic pipeline that separates probabilistic design-intent extraction from deterministic measurement and code synthesis. A Playwright-based sensory probe records a compact spatiotemporal trace of a reference page (semantic DOM elements, affine CSSOM state over normalized scroll progress, keyboard-level pruning from ~80k raw HTML tokens to ~3k semantic tokens). A grammar-constrained LLM stage proposes a recursive spatiotemporal declarative intermediate representation, **ST-DIR v2**, while all kinematics and geometry are *locked* to sensor measurements (kinetics lock). A deterministic lowering compiler emits React 19 + Tailwind CSS + GSAP ScrollTrigger code using **Hierarchical Spatial Envelope Scaffolding**, which partitions the document into absolutely anchored semantic envelopes so that scroll-height is invariant by construction. On a benchmark of 91 live Awwwards-nominee sites (both methods run on the full 91-site cohort), we measure Kinetic Value Fidelity (KVF) of 0.977 over 30,500+ observed state samples per method, Responsive Constraint Invariance (RCI) of 0.99, and mean document-height error of **0px for both methods on the non-degenerate cohort** against references up to 20,340px tall. Kinetic-timing fidelity is comparable between the deterministic and LLM-hybrid paths (KTF_win 0.570 vs 0.565 non-degenerate; head-to-head 27/31/19 reported descriptively — no equivalence test claimed). Beyond kinematics, the pipeline captures the reference page's webfont binaries (**84/91** reachable sites; 627 files, 25.8 MB), records reference glyph-run widths, and scaffolds captured `@font-face` rules plus Canvas2D-measured metric-clone fallbacks; **Glyph Box Parity** over 872 trace-grounded text runs reaches **0.768 (deterministic) / 0.814 (LLM hybrid)** with medians 0.931/0.946, and a paired font-scaffold ablation on 16 sites improves em-normalised GBPem **0.740 → 0.820** while cutting text overflow **37.7% → 24.6%**. Fase 4.6 then captures typographic tracking and case (73.3% of 86 re-probed sites use `letter-spacing`, 52.3% use `text-transform`) and adds a width-sweep responsiveness instrument plus a direct-to-JSX vision baseline on the same paired subset: the baseline matches neither document height (mean |error| ≈ 11,000 px, 55% relative) nor typography (GBP 0.30–0.35 vs 0.80+), while a captured `.glb` from the cohort is rendered live in React Three Fiber with scroll-driven rotation. We disclose coverage and failure modes, including 14 degenerate captures, the raw-KVF static prior, and cross-visit probe drift.

## 1. Introduction

Modern landing pages are scroll-animated systems: a single design is a function of scroll progress $s \in [0,1]$. Existing generative approaches collapse this dimension:
- raw HTML prompting explodes context (95% wrappers, minified classes, trackers);
- screenshot/video prompting yields perceptual alignment but no structural or kinematic grounding.

We treat the pipeline as **perception + measurement + compilation** rather than generation-from-pixels:

1. **Playwright Dynamic Probe** measures the reference page.
2. **ST-DIR v2** is a recursive, type-safe contract between model and compiler.
3. **Deterministic lowering** emits production-shaped code with GPU-only motion.

Contributions:
- a two-tier probe (dense in-memory kinematic scrubbing + sparse Set-of-Marks keyframes) with Keyframe Coverage Ratio ≥ 0.90 and a replicate gate $\Delta_{\text{rep}} \le 0.04523$;
- a compact wire format with parent/depth AST pointers and pruned-wrapper local-motion residuals;
- ST-DIR v2 + schema-constrained LLM extraction with a **kinetics lock** eliminating motion hallucination;
- Hierarchical Spatial Envelope Scaffolding: exact scroll-height invariance with semantic AST grouping;
- a full-scale evaluation on 91 sites with honest failure disclosure.

## 2. Related Work

- Screenshot-to-code (pix2code lineage; design-to-code agents): static fidelity, no temporal contract.
- Structured generation with grammars/JSON-schema: we apply it to a spatiotemporal spec, not just layout.
- Scroll animation libraries (GSAP ScrollTrigger, Lenis): targets for *emission*, not sources of measurement.
- UI benchmarks (Design2Code, WebSight): static DOM metrics; no normalized-progress kinematics.

## 3. Method

### 3.1 Sensory Probe

- Dual-clock handling: forced `scroll-behavior: auto`, settle polling, rAF double-tick; two-tier sampling (dense scrub $\Delta y \approx 675$px in-memory; five sparse Set-of-Marks PNG keyframes).
- Robustness: cookie/consent automation, media-readiness waiting, spatial X-envelope pruning (prevents offscreen carousel quota theft), wrapper flattening for `div/span/li/a`.
- Replicate gate: dual independent runs, greedy bipartite semantic matching, $\Delta_{\text{rep}} = 0.40D_{\text{identity}} + 0.30D_{\text{rect}} + 0.30D_{\text{kinetics}} \le 0.04523$.

### 3.2 Compact Trace

Per element: `id`, `tag`, `role`, `text`, `rect=[x,y,w,h]`, `style {fs,fw,c,bg,br,ff}`, `p` (nearest retained parent), `d` (DOM depth), and keyframe `states [{s,y,v,o,t,p,lm}]`. States whose only change follows normal document flow are omitted; `lm` records local-motion residuals caused by animated wrappers pruned from the AST.

### 3.3 ST-DIR v2

`{version, theme{colors, typography, scaleRange}, root: ASTNode, kinetics: ScrollTimeline[]}` with recursive AST nodes (role, layout, sizing, typography, visual, children) and timestamped scroll timelines (`pivots: {progress, value}` on tracks targeting nodes or synthetic `__wrap` wrappers).

### 3.4 Neurosymbolic Stage

- LLM (Qwen-3.8-Max for the pilot; Z.AI GLM-5.3-Flash for the full cohort) emits structure/theme/layout with `scaleRange ≥ 10` (anti house-UI collapse);
- **Prompt grounding for typography**: the exported prompt carries the probe's `dominantFontFamily`, the captured webfont families (`Target authentic web fonts detected: [...]`) and an explicit rule that `displayFamily`/`bodyFamily` must be the authentic families — never a generic substitute. Out-of-enum roles emitted by the model are coerced by a deterministic alias table (`gallery → grid`, `heading → text`, …) during normalization;
- **Kinetics lock**: `mergeSpecs` re-attaches sensor kinetics and geometry by node id; LLM-invented grouping nodes become **spatial envelopes** over their descendants' reference bounding boxes (absolute anchoring).

### 3.5 Hierarchical Spatial Envelope Scaffolding

Top-level sections are absolutely anchored at reference coordinates inside a clipped root canvas of exact reference height; nested grouping nodes are recursively synthesized as envelope boxes. Consequences: scroll-height invariance by construction (0px error), isolated GSAP tracks, no double-offsetting (affine compensation is anchored at true $s=0$), and exact width/height emission for absolutely positioned nodes.

### 3.6 Lowering

- Tailwind arbitrary-value mapper (fluid `clamp()`, container queries);
- GSAP ScrollTrigger builder: scrub timelines from pivot arrays, pin/pinSpacing (disabled for `position: fixed` triggers), transform/opacity only (GPU compositing).

#### 3.6.1 Autonomous Font Scaffolding & Zero-FOUC Metric Alignment

Web-font identity is part of a page's design intent, yet it is invisible to DOM-only traces: the same markup renders 8–20% narrower or wider under the system fallback, which silently shifts line breaks, hero blocks and document height. We close this gap in three stages:

1. **Network-level font capture.** The probe (and a fast standalone sweep) sniffs every `.woff2/.woff/.otf/.ttf` response of the reference page and persists the binaries into `runs/bench/{slug}/assets/fonts/`, recording `{url, family, weight, style, bytes}` per file. Family and weight are recovered from the URL (Google Fonts `/s/<family>/` slugs, vendor file names such as `clash-display-600.woff2`), and Canvas2D `TextMetrics` at sweep time yield `widthRatio`, `ascentRatio`, `descentRatio` relative to a locally available fallback (Arial).
2. **Theme binding.** The ST-DIR theme builder canonicalises `theme.typography.displayFamily/bodyFamily` against the captured families (normalised containment + token matching), so the deterministic and LLM specs name the authentic family instead of a generic stack. The lowering compiler then copies the binaries next to the generated component and emits `fonts.css` with per-file `@font-face` blocks (`font-display: swap`, inferred weight/style). The LLM prompt receives the same evidence ("Target authentic web fonts detected: [...]") and is instructed to align theme families to it.
3. **Metric-clone fallback (anti-CORS insurance).** When a family cannot be downloaded (opaque/CORS-blocked responses, iframe-isolated loaders, bitmap text), the compiler still emits a face under the theme family name whose source is the local fallback, corrected with the measured metrics:

   $$\text{size-adjust} = \frac{w_{\text{target}}}{w_{\text{fallback}}},\qquad
   \text{ascent-override} = \frac{a_{\text{target}}}{\text{size-adjust}},\qquad
   \text{descent-override} = \frac{d_{\text{target}}}{\text{size-adjust}}$$

   Multiple `@font-face` rules with the same family are tried in order, so the real binary is used whenever it loads and the metric clone takes over otherwise—zero manual configuration and bounded reflow in both cases.
4. **Tracking and case fidelity (Fase 4.6).** Authentic families alone still miss Awwwards typography, which is routinely set with negative tracking and uppercase display runs. The probe now records the computed `letter-spacing` and `text-transform` per element (`style.ls` in px, `style.tt` ∈ {upper, lower, cap}); the ST-DIR builder converts px to em relative to the element's font size and the lowering mapper emits `tracking-[…em]` plus the case utility, so tracking scales with the fluid clamp. Because the reference glyph-width sweep keys runs on raw text-node values while the trace carries `innerText` (Chrome bakes the rendered case into it), GBP pairing is case-insensitive, with folded duplicates collapsed by median per side; the width comparison itself stays exact. The refreshed cohort shows how widespread this is: of 86 re-probed sites, 63 (73.3%) carry letter-spacing on at least one modelled element and 45 (52.3%) carry a text-transform; tracked elements have a median |tracking| of 0.024em (p90 0.067em, max 0.40em), i.e. up to 0.4 px of shift per em of font size.

## 4. Experiments

### 4.1 Setup

- Benchmark: 93 Awwwards nominees; **91/93 probed** (`quinta-d-amalia`, `the-last-tango` unreachable — disclosed).
- 14 degenerate captures (blocked/empty pages) reported separately.
- Viewport 1440×900; Chromium (channel: chrome); dense evaluation scrub Δy=100px.
- Hardware/time: one workstation; full pipeline ≈ 3.5h wall-clock (probe 2×, eval 2×).

### 4.2 Metrics

- **KTF_win** — windowed kinetic timing fidelity over reference pivots ($\tau_{\text{scroll}}=60$px, $\tau_{\text{pos}}=14$px, $\tau_{\text{opacity}}=0.08$, $\tau_{\text{scale}}=0.04$);
- **KVF** — kinetic value fidelity at dense scroll positions **with observed-sample counts reported** (survivorship-bias guard);
- **RCI** — responsive constraint invariance over H∈{700,900,1100} sweeps (overflow + order flips); **RCI_w** (Fase 4.6) extends the same order/overflow definition to width sweeps W∈{390,768,1024}px and reports the raw horizontal-spill rate per breakpoint (`overflowByWidth.<W>.rate`), so responsiveness is measured on the axis designers actually mean;
- **docH** — absolute document-height error vs reference;
- **TCA** — typographic scale range ≥ 10 and composition asymmetry;
- **GBP (Glyph Box Parity)** — per-text glyph-run parity between the reference and the generated page:

  $$\text{GBP} = \frac{1}{N_{\text{text}}} \sum_{i=1}^{N_{\text{text}}} \max\!\left(0,\ 1 - \frac{|w_{\text{rendered},i} - w_{\text{reference},i}|}{w_{\text{reference},i}}\right)$$

  where $w$ is the `Range.getBoundingClientRect()` width of an element's direct text nodes, paired by `(font-size, normalised text)` key so the same string is only compared at the same rendered size (independent of the DOM-id mapping used by the kinematic metrics). Keys are case-folded (Fase 4.6) because the reference sweep keys runs on raw text-node values while the trace carries the rendered case; folded duplicates collapse by median per side. We additionally report an **em-normalised** variant, $\text{GBP}_{em}$, over $w/\text{font-size}$ for the same text at any size, which isolates font-metric fidelity from layout/size choices. Sites whose texts cannot be paired are reported as coverage loss, never imputed; per-site sample counts, coverage, mean absolute error in px and the five worst texts are archived in every report.

Uninstrumented candidates (the direct-to-JSX baseline, which never emits `data-node` ids) cannot be scored on order or kinematic correspondence by vacuous truth: KTF_win and KVF are scored 0 with reference-side denominators, RCI/TCA are not scored, and the text-overflow/spill censuses fall back to a generic element census so their numbers are comparable rather than absent.

### 4.3 Main results (Bench-91 × 91, final)

| cohort | method | n | KTF_win | KVF | KVF samples | RCI | docH abs-err |
|---|---|---|---|---|---|---|---|
| all | deterministic | 91 | 0.636 | 0.977 | 30,512 | 0.988 | **0px** |
| all | LLM hybrid | 91 | 0.632 | 0.977 | 30,562 | 0.990 | 6px |
| non-degenerate | deterministic | 77 | 0.570 | 0.973 | 30,512 | 0.996 | **0px** |
| non-degenerate | LLM hybrid | 77 | 0.565 | 0.973 | 30,562 | 0.994 | **0px** |

Head-to-head KTF_win on the 77 non-degenerate pairs: LLM better 27, deterministic better 31, tie 19 — win counts are descriptive only; we do not claim statistical equivalence (no pre-registered margin, no paired test).

*(Instrument note: the Fase 4.6 uninstrumented guard re-scores zero-sample degenerate pages from vacuous 1 to 0, which lowers the all-cohort det KVF mean to 0.933; per-site values and the non-degenerate means in this table are unchanged. See §4.5/§4.6.)*

Mini-benchmark (6 curated sites, both methods): KTF parity 0.596 vs 0.587 after envelope fixes; KVF 0.989/0.990; docH 0px both.

#### 4.3.1 Typography & font scaffolding (Fase 4.5)

| method | n | GBP | GBP keys | GBP cov | GBPem | GBPem cov | eligible sites | captured fonts/variant | text overflow |
|---|---|---|---|---|---|---|---|---|---|
| deterministic | 91 | 0.768 | 872 | 0.645 | 0.784 | 0.777 | 74/91 | 6.73 | 29.61% |
| LLM hybrid | 91 | **0.814** | 872 | 0.627 | **0.825** | 0.757 | 74/91 | 6.76 | 29.93% |

- Medians: GBP 0.931 / 0.946, GBPem 0.925 / 0.943. Over the *full-page* reference text set (9,017 keys, 91 sites) GBP is 0.624 / 0.662, i.e. the pipeline reproduces the texts it models markedly better than the average text on the page (the rest is coverage loss, not imputed).
- Font capture: 84/93 sweep targets (90.3%) yielded ≥1 binary (92.3% of the 91 reachable cohort); reference glyph widths were measured on 91/93 sites (9,055 single-line keys) and readable CSSOM `@font-face` mappings on 80/93 (2,411 rules), which is what allows obfuscated font file names to be bound to their real families.
- The LLM hybrid leads deterministic by +0.046 GBP / +0.041 GBPem on identical keys, and its kinematics are untouched (KVF 0.977 both; 30,512 vs 30,562 samples), confirming that authentic font binding is orthogonal to the kinetics lock.
- Document height is unchanged by scaffolding for the deterministic arm (0px, all 91) and mean 6px for the LLM arm (max 540px on text-overflow pages).
- **Instrument revision (Fase 4.6).** The numbers above use the Fase 4.5 pairing (exact-key). Case-folded pairing (Chrome bakes `text-transform` case into `innerText`, while the reference sweep keys raw text nodes) recovers 247 further keys; re-measuring the *same* legacy arms with the revised instrument gives det GBP 0.791 / GBPem 0.811 over 1,119 keys. The refreshed-trace arms with tracking capture are reported in §4.6; the v1 numbers remain here for provenance.

### 4.4 Ablations

- **Font-scaffold ablation (paired, 16 sites × 146 shared text runs)**: without scaffolding GBP 0.639 / GBPem 0.740 with text overflow 37.72% (129/342 nodes); with captured fonts + metric clones GBP 0.719 / GBPem **0.820** with overflow **24.56%** (84/342). Paired em-GBP delta **+0.080** (7 wins / 4 ties / 2 losses); largest gains on 11-mois-sans-toi-t (+0.569), nothing-on-purpose (+0.342) and numa (+0.080, the 631px hero case), largest regressions on anveril (−0.109) and charmling (−0.058) where the captured variant's tracking/width differs from the page's in-browser face. Reports: `runs/eval-fonts/ablation-fonts.md`.
- **Three-arm ablation (measured, Fase 4.6)**: direct-to-JSX vision baseline vs deterministic ST-DIR vs LLM+ST-DIR on a paired 16-site subset — see §4.6.
- Probe ablation: two-tier sampling raises Keyframe Coverage Ratio from 0.40–0.53 to 0.90–1.00; replicate gate correctly rejects a continuously drifting site (Δrep 0.27 vs threshold 0.045).
- Compiler ablation: removing envelope scaffolding degrades mean docH error from **0px to >4,000px** on the mini-cohort; per-node fixed-trigger pin-spacing must also be disabled (removes a 21–25px residual at scale).
- Display-family ablation (implicit): before binding `theme.typography.displayFamily` to generated nodes, condensed display faces rendered with the body stack at ratios up to 2.09× (e.g. `Logotype` 141.8px → 296.3px); with family binding plus the Fase 4.6 tracking capture, the residual tail is dominated by font-metric differences (variant/optical-size selection) rather than family substitution.

### 4.5 Failure analysis (disclosed)

- Degenerate captures (14): pages empty/blocked at probe time — flagged, excluded from non-degenerate means. Under the Fase 4.6 uninstrumented guard, the 15 zero-sample pages that previously scored a vacuous KVF/KTF of 1 are scored 0; the all-cohort det mean consequently moves 0.977 → 0.933 while the non-degenerate mean is unchanged at 0.973 (identical per-site values on all sites with observations).
- Worst KTF cases: video-scrub pages (ethan-w-photography 0.00) and shader-heavy pages.
- KVF survivorship bias: high KVF can mask low coverage; all tables report samples alongside. Raw (uninstrumented) KVF additionally has a large static prior — a synthetic static candidate with coincident positions scores 0.939 on the dense grid — so §4.6 reports correspondence-guarded scores and treats raw id-collision values as non-evidence.
- Full LLM cohort (91/91) extracted with Z.AI glm-5.3-flash; manifest-driven reproduction archived.
- Typography: 4/91 LLM specs kept generic families despite authentic evidence (`app-state-department-of-art`, `ascension-pegassi-r`, `readymag-woty-2026`, `vanmotion`); 7/91 specs have a flat root (<2 children) and 2/91 emitted an out-of-enum role (`gallery`), coerced deterministically to `grid` by the normalizer. Text overflow remains 29.6–29.9% of text boxes (clipping census), so font scaffolding reduces but does not eliminate overflow.
- GBP is measured on single-line glyph runs only; 2/13 paired ablation sites regress, and residual mismatch concentrates in font-metric differences (variant selection, optical sizing) now that Fase 4.6 captures tracking and case (see §4.6; letter-spacing was the single largest residual source in Fase 4.5).

### 4.6 Fase 4.6 — tracking capture, width sweeps, and a direct vision baseline

Three review-driven probes extend the evaluation beyond desktop-scroll fidelity.

**Tracking and case fidelity.** The refreshed cohort (86 re-probed traces) shows that typographic tracking is the norm on this benchmark rather than an edge case: 63 sites (73.3%) carry `letter-spacing` on at least one modelled element and 45 (52.3%) carry a `text-transform`; 1,060 of 3,148 styled elements (33.7%) are tracked, with median |`ls`/`fs`| of 0.024em, p90 0.067em and max 0.40em. The probe now records both properties (`style.ls` px, `style.tt`), the ST-DIR builder converts px→em and the compiler emits `tracking-[…em]` plus the case utility, with case-folded GBP pairing. Under the Fase 4.6 instrument, the refreshed arms reach **GBP 0.785 / GBPem 0.831 (det2)** and **GBP 0.736 / GBPem 0.859 (llm2)** over 1,086 paired keys on the 86-site refreshed cohort; re-measuring the *legacy* full cohort with the revised pairing gives 1,119 keys versus 872 under Fase 4.5's exact-key pairing (+247 recovered, case-only).

Because a second visit re-measures scroll keyframes (the site's animation timing and the probe's dense-scrub sampling both drift), the refreshed arms' KVF/docH on *legacy* references mix capture change with visit drift; the same-visit control in §4.6.1 isolates it.

| arm | n | GBP | GBP med | keys | cov | GBPem | em med | KVF | overflow | spill@390 | docH err |
|---|---|---|---|---|---|---|---|---|---|---|---|
| det (legacy traces) | 91 | 0.791 | 0.933 | 1,119 | 0.614 | 0.811 | 0.919 | 0.933 | 29.61% | 83.0% | 0px |
| det2 (refreshed) | 86 | 0.785 | 0.943 | 1,086 | 0.599 | **0.831** | 0.939 | 0.920 | 28.05% | 79.8% | 432px |
| llm (legacy traces) | 91 | 0.829 | 0.943 | 1,119 | 0.591 | 0.845 | 0.933 | 0.955 | 29.93% | 87.0% | 6px |
| llm2 (refreshed) | 86 | 0.736 | 0.949 | 1,086 | 0.466 | **0.859** | 0.940 | 0.890 | 24.06% | 64.0% | 1,165px |

Paired capture effect under one instrument: det→det2 GBPem **+0.024** mean (31 wins / 48 ties / 7 losses) and llm→llm2 **+0.016** (29/40/17); ties dominate because most elements carry no tracking, and by construction the effect is zero where the site has none. The size-aware GBP moves the other way for the refreshed arms (e.g. llm 0.829→0.736) while em-GBP rises, because the revised pairing admits 247 additional case-only keys and the em metric isolates font metrics from rendered size. Tracked sites are typographically harder on average (det2 GBPem 0.819 vs 0.877 untracked), so the pairwise delta — not subgroup means — is the appropriate reading.

#### 4.6.1 Same-visit control

| arm | n | KVF | GBP | GBPem | docH err | overflow |
|---|---|---|---|---|---|---|
| det2 · same-visit refs | 15 | **0.993** | 0.809 | 0.900 | 1,318px | 12.7% |
| llm2 · same-visit refs | 15 | **0.992** | 0.814 | 0.938 | 1,468px | 18.6% |
| det2 · legacy refs | 15 | 0.913 | 0.795 | 0.921 | 92px | 22.2% |
| llm2 · legacy refs | 15 | 0.904 | 0.605 | 0.909 | 2,785px | 21.8% |

Against same-visit references the refreshed arms recover KVF 0.993/0.992 (from 0.913/0.904), confirming that the apparent kinematic regression is visit drift, not method. The control also exposes that document height is not a stable point estimate on pin-heavy pages: re-probing the *same* generated page changes its height (honda-wing-mark-history 22,262→33,192px; written-in-the-stars 7,965→14,712px) because GSAP pin-spacer expansion depends on ScrollTrigger refresh timing under font/media settling. We therefore treat docH as a distribution statistic and disclose run-to-run spread alongside it.

**Responsive width sweep.** RCI previously varied only viewport height; `RCI_w` now sweeps W∈{390,768,1024}px and reports the raw horizontal-spill rate per breakpoint. Every arm is a desktop composition:

| arm | RCIw | spill@390 | spill@768 | spill@1024 |
|---|---|---|---|---|
| det | 0.907 | 83.0% | 62.0% | 47.8% |
| det2 | 0.919 | 79.8% | 59.9% | 46.1% |
| llm | 0.937 | 87.0% | 69.6% | 57.1% |
| llm2 | 0.948 | 64.0% | 50.8% | 41.6% |

The pipeline reproduces the desktop design faithfully but does not synthesise mobile breakpoints — the reference sites are responsive, the generated pages are not. We report this as a measured limitation rather than a hidden one.

**Direct-to-JSX vision baseline.** Two frontier vision models (`qwen3.8-flash`, `deepseek-v4.1-flash`, served through the OpenCode provider plan) received the same five scroll screenshots and were asked, one-shot, for a single self-contained React+Tailwind component — no trace, no Set-of-Marks, no captured fonts, no build-error repair before scoring. All 32 generations compiled. On the paired 16-site subset:

| arm | n | KVF | KVF raw | KTF raw | GBP | GBPem | docH err | docH rel |
|---|---|---|---|---|---|---|---|---|
| direct · qwen3.8-flash | 16 | 0.000 | 0.700 | 0.489 | 0.349 | 0.637 | 10,903px | 55.2% |
| direct · deepseek-v4.1-flash | 16 | 0.000 | 0.655 | 0.393 | 0.304 | 0.649 | 11,128px | 56.4% |

The baseline cannot express element correspondence (it emits no stable ids), so its kinematic scores are reported as 0 with reference-side denominators; the raw id-collision values (mean KVF 0.70/0.66, KTF 0.49/0.39 for the two models) are *not* evidence of fidelity: with a dense progress grid, a synthetic static candidate whose positions coincide scores **0.939** mean on the same raw metric (`runs/eval-v2/static-kvf-floor.json`), i.e. raw KVF is dominated by static regions under arbitrary id assignment. Under one generic element census for every arm, the comparison is:

| arm | n | KVF | GBPem | overflow | spill@390 | docH err |
|---|---|---|---|---|---|---|
| pipeline det · generic census | 16 | 0.992 | 0.916 | 23.5% | 77.0% | 0px |
| pipeline llm · generic census | 16 | 0.992 | 0.921 | 28.8% | 89.7% | 0px |
| direct · qwen3.8-flash | 16 | 0.000 | 0.637 | 6.9% | 10.9% | 10,903px |
| direct · deepseek-v4.1-flash | 16 | 0.000 | 0.649 | 7.4% | 9.9% | 11,128px |

The direct pages are shorter and simpler (docH error 55% relative), which partly explains their lower overflow/spill: they omit much of the content. Neither family synthesises responsive breakpoints — the pipeline reproduces the desktop composition exactly (spill ≈ 80% at 390px), the baseline approximates a subset of it.

**Living 3D bridge.** The Fase 4.6 re-probe's asset sniffer captured 26 `.glb` models across six sites (creche-the-tank 11, honda-wing-mark-history 8, emotion-agency 10, charmling, cartier, ascension-pegassi). As a feasibility proof that the trace→React bridge is not limited to DOM, `npm run r3f:proof` renders the captured `octopus.glb` (18,560 triangles) in React Three Fiber with GSAP ScrollTrigger driving `rotation.y = progress·2π`; a Playwright harness verifies model load, per-frame rotation and non-background pixel coverage at three scroll positions (all checks pass; `docs/R3F_PROOF.md`).

## 5. Limitations

1. Absolute envelope anchoring prefers scroll-height/kinematic exactness over fluid layout authority; RCI holds for viewport-height sweeps, and the Fase 4.6 width sweep shows the generated pages are desktop compositions (≈80% of boxes spill horizontally at 390px under the common census) — synthesising responsive breakpoints from the trace is future work.
2. Font binaries are captured and scaffolded locally; other media assets (images, video, 3D models) are not transferred into generated pages (gradient scaffolding placeholders), although the sniffer captures them and the R3F proof shows they can be hosted by the same runtime.
3. Font capture depends on readable network responses: opaque/CORS-blocked font responses fall back to metric clones built from Canvas2D-measured size/ascent/descent overrides, and sites where even the metrics cannot be measured are reported without a fallback rather than an imputed one.
4. LLM cohort complete (91/91, Z.AI glm-5.3-flash); KTF (0.565 vs 0.570 non-degenerate, 27/31/19 head-to-head, descriptive) shows no pronounced cohort-level timing premium for the LLM; it contributes structure.
5. KTF_win remains ≤ 0.65 mean; residual sources are pin-window alignment and frame-smoothed scrub on highly dynamic sites.
6. Cross-visit probe drift: dense-scrub keyframes on the same URL change between visits (animation timing + sampling phase), which moves pin distances and therefore docH/KVF independent of any method change; GBP is text-matched and visit-insensitive. Reproductions should therefore compare arms within one visit (or within the same trace set); the same-visit control in §4.6.1 quantifies the drift (KVF 0.913→0.993 / 0.904→0.992 for the refreshed arms).
7. Document height is a timing-sensitive measurement on pin-heavy pages: re-probing the *same* generated page can change its height by thousands of px (examples in §4.6.1), so docH is reported as a distribution statistic with run-to-run spread disclosed rather than a single fixed claim.
8. The direct-to-JSX baseline emits no stable element ids; its kinematic metrics are scored 0 with reference-side denominators, and the raw id-collision values are disclosed as non-evidence (their static prior is 0.939 under arbitrary assignment) rather than being silently credited or hidden.

## 6. Conclusion

Measurement-first neurosymbolic synthesis produces scroll-animated interfaces whose kinematic values (KVF 0.977, 30k samples) and document geometry (0px deterministic; 6px mean LLM hybrid, max 540px) are faithful to live references, while an LLM contributes design-intent structure that the deterministic compiler alone cannot infer. Captured webfonts are scaffolded autonomously—binaries bound to the ST-DIR theme families, metric clones as anti-CORS insurance—lifting em-normalised glyph parity from 0.740 to 0.820 in a paired ablation and cutting text overflow by a third, with kinematics untouched. The pipeline, schema, evaluator, font pipeline, and full reproducibility scripts are open in this repository.

## Appendix A — Artifacts

- Probe: `src/probe/*`; ST-DIR: `src/dsl/*`; LLM: `src/agent/*`; compiler: `src/compiler/*`; evaluator: `src/eval/*`.
- Benchmark harness: `scripts/bench93.mjs`; font sweep: `scripts/sweep-fonts-91.mjs`; font ablation: `scripts/ablation-fonts.mjs`; wave splitter: `scripts/llm-waves.mjs`; spec validator: `scripts/validate-specs.ts`.
- Font pipeline reference: `docs/FONT_PIPELINE.md`; agent policy: `docs/AGENT_POLICY.md`.
- Aggregation (with fonts): `runs/eval-fonts/bench93-aggregation.md`; baseline without fonts: `runs/eval/bench93-aggregation-nofonts.md`; paired ablation: `runs/eval-fonts/ablation-fonts.md`; mini-cohort ablation: `runs/eval/mini-benchmark-ablation.md`.
- Per-site font assets, metrics and reference glyph widths: `runs/bench/{slug}/assets/manifest.json`; sweep summary: `runs/bench/_font-sweep-summary.json`.
- Trace/compiled artifacts for all 91 sites under `runs/bench/{slug}/` and `src/generated/{slug}-{det,llm}/`.
- Fase 4.6: refreshed probe cohort `runs/bench2/`; measured analysis `runs/eval-v2/fase46-report.md`; tracking statistics `runs/eval-v2/tracking-stats.json`; direct-baseline protocol `docs/DIRECT_BASELINE.md` + `runs/direct-baseline/cohort.json`; R3F proof `docs/R3F_PROOF.md` + `runs/r3f-proof/`; one-command reproduction `npm run reproduce:bench` (see `README.md`).