# STAGE95 — Fresh Re-Probe & Full Strict `PASS` Verification on `cohort75`

**Status:** CLOSED
**Date:** 2026-11-22
**Baseline HEAD:** `c1d1d33` (post-STAGE94)

---

## 1. Objective & Frozen Contract

Re-probe the 4 previously non-full-PASS `cohort75` sites (`lume-land`, `howvideo`, `locomotive`, `pudding-ew`) into an isolated directory (`runs/stage95-fresh-cohort/`) using the upgraded STAGE88+90+94 sensors (with identical `cohort75` parameters: `1440×900`, `max-elements=600`, `max-keyframes=80`, `dense-step=25`, `time-window=12000`, `time-runs=2`, `--interaction-discover`, `--channel chrome`) while keeping baseline `runs/cohort75/*` completely untouched.

Verify every site with the full offline pipeline (`src/dsl/run.ts` → `src/compiler/run.ts` → `scripts/demo-run.ts --offline --channel chrome` **×2 deterministic**) under **unchanged frozen tolerances** (`MIN_LIFT = 0.25`, `VACUOUS_BASELINE = 0.985`, `stabilityThreshold = 0.995`) and verify zero regressions on the 3 existing full-PASS baseline anchors (`brittanychiang`, `overreacted`, `cuberto`).

---

## 2. General Root Causes Fixed During STAGE95 (Zero Site Hardcoding)

1. **Finite vs infinite Web Animation freeze (`src/probe/determinism.ts`):**
   - `freeze()` now calls `anim.finish()` on finite one-shot Web Animations (`iterations !== Infinity`) so page preloaders and reveal transitions settle cleanly instead of freezing mid-fade, while keeping `anim.pause()` on infinite ambient loops (`iterations === Infinity`).
2. **Fullscreen fixed splash/preloader settle guard (`src/probe/scroll-sampler.ts`):**
   - Added `waitForSplashPreloader(page)` in `captureSettledFrames` (before scrolling and before `freezePage`) so scrollable pages with an opaque fullscreen `position: fixed` preloader (`zIndex >= 50`, `opacity > 0.05`, `< 3` interactive controls) finish dismissing before freezing `rAF`/timers. Zero overhead (~1ms) on pages without a preloader.
   - Reduced default parallel tab concurrency in `captureSettledFrames` from `rest.length` to `2` (`options.parallel ?? 2`) to eliminate CPU contention during multi-tab clean-load settle.
3. **Reference-frame offset parity for multi-phase snapshots (`src/probe/extractor.ts`):**
   - Moved `captureSettledFrames` ahead of `snapshotDynamicMedia` so multi-phase SVG/video band captures jump to the exact `referenceFrames[i].offsetY` measured on the clean-load arm.
4. **Pruned single-text-descendant typography inheritance (`src/probe/dom-pruner.ts`):**
   - Fixed pruned wrapper font-size recovery so parent nodes (`<li>`, etc.) whose sole text descendant was merged inherit the leaf typography metrics cleanly instead of collapsing to container default font size.
5. **Single-line leaf `lineHeight` cap & `mix-blend-mode: difference` light→dark guard (`src/dsl/build-stdir.ts`):**
   - Single-line leaf text elements (`height <= fs * 1.35 && fs * lh > height + 2`) cap emitted `lineHeight` to `height / fs` (eliminating `+5px` inline header link vertical box drift).
   - Fixed layers using `mix-blend-mode: difference/exclusion` that explicitly transition text color from light to dark across scroll drop static `mixBlendMode` so scrolled `#000` ink remains crisp on white surfaces instead of inverting to invisible white-on-white.
6. **Alpha-lost opaque-black WebGL canvas guard on bright pages (`src/dsl/build-stdir.ts`):**
   - Extended `isClearedOpaqueBlackPng` with `allowAlphaLostBlackCanvas` (active only for `<canvas>` with no CSS `background` on a bright ground `luminance > 0.7`): rejects RGBA WebGL snapshots with `< 2%` transparent pixels, all 4 corners opaque pure-black (`r,g,b <= 4, a >= 245`), and `>= 80%` opaque pure-black surface, while preserving genuine transparent WebGL canvases (`transpRatio >> 0.02`) and canvases with non-black corners.

---

## 3. Verified Results (`runs/stage95-fresh-cohort/proof.json`)

Executed via `STAGE95_REUSE_PROBE=1 node scripts/stage95-cohort-fullpass.mjs` (every site run **×2 offline** with `--offline --channel chrome`):

| Site | Probe Source | Before (STAGE91–93) | After (STAGE95) | Pass / Fail / Unv / Vac | Visual Lifts (`0.00 / 0.25 / 0.50 / 0.75 / 1.00`) | Det ×2 |
| --- | --- | --- | --- | --- | --- | --- |
| `lume-land` | fresh STAGE94+95 | `INCOMPLETE` (vacuous) | **`PASS`** | **`43 / 0 / 0 / 0`** | `✓0.7105 / ✓0.5350 / ✓0.7416 / ✓0.3082 / ✓0.8809` | `true` |
| `howvideo` | fresh STAGE94+95 | `FAIL` (`1.00 = 0.2145`) | **`PASS`** | **`26 / 0 / 0 / 0`** | `✓0.8605 / ✓0.3939 / ✓0.8283 / ✓0.5789 / ✓0.8863` | `true` |
| `locomotive` | fresh STAGE94+95 | `INCOMPLETE` (vacuous) | **`PASS`** | **`25 / 0 / 0 / 0`** | `✓0.9364 / ✓0.2624 / ✓0.9345 / ✓0.6042 / ✓0.5924` | `true` |
| `pudding-ew` | fresh STAGE94+95 | `FAIL` (`66/1`, ref unhydrated) | `FAIL` (1 residual) | `65 / 1 / 0 / 0` | `✓0.8658 / ✓0.7019 / ✓0.8901 / ✗0.0823 / ✓0.7563` | `true` |
| `brittanychiang` | cohort75 baseline | `PASS` (`63/0/0/0`) | **`PASS`** | **`63 / 0 / 0 / 0`** | `✓0.7543 / ✓0.7271 / ✓0.7224 / ✓0.6898 / ✓0.6636` | `true` |
| `overreacted` | cohort75 baseline | `PASS` (`36/0/0/0`) | **`PASS`** | **`36 / 0 / 0 / 0`** | `✓0.8768 / ✓0.8473 / ✓0.8070 / ✓0.7958 / ✓0.7963` | `true` |
| `cuberto` | cohort75 baseline | `PASS` (`84/0/0/0`) | **`PASS`** | **`84 / 0 / 0 / 0`** | `✓0.6692 / ✓0.8068 / ✓0.6093 / ✓0.8001 / ✓0.7364` | `true` |

### Summary Metrics
- **Strict FULL `PASS` (`fail = 0`, `unverified = 0`, `vacuous = 0`, `referenceFaithful = established`):** **`3/7` → `6/7` (`85.7%`)**.
- **Vacuous / Unverified checks across all 7 sites:** **`0` vacuous, `0` unverified** (100% non-vacuous verdicts).
- **Determinism ×2:** **`7/7` (`100%`)**.
- **Honest residual (`pudding-ew` `visual:0.75 = 0.0823`):** Progressive hydration + reference-offset parity hydrated the interactive chart on BOTH reference and candidate frames and boosted `0.00 / 0.25 / 0.50 / 1.00` to `0.8658 / 0.7019 / 0.8901 / 0.7563`. The single remaining miss at `0.75` reflects a `+183px` lazy-expansion scroll-height difference between clean-load (`25,149px`) and post-sweep (`25,689px`) combined with continuously scrolling horizontal marquee word bars; reported honestly without tolerance relaxation.
- **Unit & Regression Tests:** `npm run typecheck && npm test` — all **24/24** suites PASS (including new Tests 45–46 in `src/dsl/build-stdir.test.ts`).
