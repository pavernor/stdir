# STAGE89 — Visual-Heavy Cohort Pass-Rate Lift (`cohort75`)

**Status:** CLOSED — TARGET MET (`5/7` zero-fail `traceConsistent=PASS`, `3/7` strict full `PASS`, `7/7` deterministic ×2 offline, `24/24` unit test suites green)
**Date:** 2026-11-22
**Baseline HEAD:** `82a2ed8`

---

## 1. Frozen Contract Verification

- **Frozen tolerances UNCHANGED:** `MIN_LIFT = 0.25`, `VACUOUS_BASELINE = 0.985`, `MIN_ABSOLUTE_SCORE = 0.55`, layout/luminance/centroid/rotation tolerances untouched.
- **Zero site-specific hardcoding:** All 6 general fixes operate purely on geometric, PNG pixel, content-hash, DOM, or ScrollTrigger protocol invariants.
- **Zero regressions:** `brittanychiang` (`63/0/0/0`) and `overreacted` (`36/0/0/0`) remain strict `PASS`; `npm run typecheck` + `npm test` (`24/24` suites, including new Tests 40–43 in `build-stdir.test.ts` and Test 25 in `react-generator.test.ts`) pass cleanly.
- **Offline determinism:** Every site ran `trace → buildSTDIR → compileReact → demo-run --offline --channel chrome` **×2** in isolated temporary workspaces (`scripts/stage89-cohort-proof.mjs`); `7/7` sites produced identical verdicts and check counts across both runs (`allDeterministic = true`).

---

## 2. General Fixes Shipped

1. **Fix A (`scripts/demo-run.ts`):** When a terminal reference frame (`progress >= 0.999`) carries `offsetAdjusted` (reference clamped to its actual document end), align candidate scroll to `maxScroll` (candidate's actual document end) instead of stopping short above the footer.
2. **Fix B (`src/dsl/build-stdir.ts` — `isClearedOpaqueBlackPng`):** Pure-Node `zlib` PNG decoder (filter types 0–4, colorTypes 0/2/6) skips single-frame `<canvas>` `element.shot` on non-dark pages (`relativeLuminance(ground) > 0.2`) when 100% of pixels are solid opaque black (`R=0, G=0, B=0, A>=250`, classic WebGL `preserveDrawingBuffer: false` buffer clear).
3. **Fix C (`src/probe/extractor.ts` + `src/dsl/build-stdir.ts`):** Viewport-intersection guard on multi-phase `canvasFrames`: `extractor.ts` no longer clamps negative off-screen coordinates (`y < 0`) to `y = 0`, and `build-stdir.ts` filters off-screen frames using measured `settledGeometry` so valid `poster` / `frozenPoster` is never overwritten by unrelated downstream sections.
4. **Fix D (`src/compiler/behavior-builder.ts`):** All `trigger.kind === 'scroll'` `timeTracks` bind `end: startPx` with 1px floor tolerance (`Math.floor(raw) - 1`), preventing inverted (`end < start`) unreachable ScrollTriggers for elements whose initial bottom lies above `startPx`.
5. **Fix E (`src/dsl/build-stdir.ts`):** Fixed `neededDocH` floor (`totalScrollHeight` already equals `maxScroll + viewportHeight`, removing the erroneous `+ viewportHeight` inflation) and skipped `fixed`/`sticky` root elements so fixed top chrome is never stretched to full document height.
6. **Fix F (`src/dsl/build-stdir.ts` — `loadCapturedMediaByHash`):** Content-addressed SHA-256 prefix (`<sha256[:12]>_`) disk-index fallback in `localizeMediaUrl` recovers already-captured assets in `assets/media/` even when lazy-loaded files missed `assets/manifest.json`.
7. **Fix G (`src/dsl/build-stdir.ts`):** Pruned SplitText/word-mask bleed recovery restores compensating border-box padding (`|mt/mb/ml/mr|`) on overflow-clip/hidden leaf text spans with symmetric negative bleed margins whose inner padding wrapper was pruned, re-aligning glyph baselines with unpruned siblings without changing outer bounding boxes.

---

## 3. Before vs After Results (`runs/stage89-cohort/proof.json`)

| Site | Baseline (`cohort75`) | STAGE89 (×2 offline) | Checks (`pass/fail/unv/vac`) | Determinism | Visual Lifts (`0.00 / 0.25 / 0.50 / 0.75 / 1.00`) |
|---|---|---|---|---:|---|
| `brittanychiang` | **PASS** (`63/0/0/0`) | **PASS** (`trace=PASS`) | `63/0/0/0` | `true` | `✓0.7543 / ✓0.7271 / ✓0.7224 / ✓0.6898 / ✓0.6636` |
| `overreacted` | **PASS** (`36/0/0/0`) | **PASS** (`trace=PASS`) | `36/0/0/0` | `true` | `✓0.8726 / ✓0.8473 / ✓0.8070 / ✓0.7958 / ✓0.7963` |
| `cuberto` | FAIL (`82/2/0/0`) | **PASS** (`trace=PASS`) | **`84/0/0/0`** | `true` | **`✓0.6692 / ✓0.8068 / ✓0.6093 / ✓0.8001 / ✓0.7364`** |
| `lume-land` | FAIL (`42/1/0/2`) | **0-FAIL** (`trace=PASS`, `verdict=INCOMPLETE`) | **`43/0/0/2`** | `true` | `○0.7046 / ✓0.4787 / ✓0.4025 / ✓0.7823 / ✓0.8751` |
| `locomotive` | FAIL (`14/1/1/2` / `rd1: 8/6/0/3`) | **0-FAIL** (`trace=PASS`, `verdict=INCOMPLETE`) | **`17/0/0/1`** | `true` | `○- / ✓0.3712 / ✓0.5536 / ✓0.9920 / ✓0.7093` |
| `howvideo` | FAIL (`25/1/0/0`) | FAIL (`trace=FAIL`) | `25/1/0/0` | `true` | `✓0.8599 / ✓0.4756 / ✓0.5403 / ✓0.8607 / ✗0.2145` |
| `pudding-ew` | FAIL (`63/4/0/0`) | FAIL (`trace=FAIL`) | `64/3/0/0` | `true` | `✓0.8602 / ✓0.6205 / ✗0.0432 / ✗-0.0218 / ✗0.2234` |

### Summary Metrics
- **Zero-fail (`traceConsistent = PASS`, 0 fail / 0 unverified):** **`2/7 (28.6%)` → `5/7 (71.4%)`**
- **Strict full `PASS` (`referenceFaithful = established`, 0 vacuous):** **`2/7` → `3/7`** (`cuberto` `84/0/0/0` promoted alongside `brittanychiang` & `overreacted`)
- **Honest vacuous (zero fails, zero unverified):** `lume-land` (`43/0/0/2`: ambient top frame on live site) and `locomotive` (`17/0/0/1`: `visual:0.00` null baseline ≥ 0.985)
- **Honest remaining fails:** `howvideo` `visual:1.00` (`lift=0.2145 < 0.25` in near-saturated `null=0.931` regime with live sidebar scrollTop divergence) and `pudding-ew` `0.50/0.75/1.00` (multi-chapter scrollytelling SVG/DOM overlap; `0.25` already lifted `0.013 → 0.6205`).
- **Artifacts:**
  - Proof JSON: `runs/stage89-cohort/proof.json`
  - Proof runner: `scripts/stage89-cohort-proof.mjs`
  - Unit tests: `src/dsl/build-stdir.test.ts` (Tests 40–43), `src/compiler/react-generator.test.ts` (Test 25)
