# STAGE91 — Scrollytelling Precision & Sticky Stacking Order

**Status:** CLOSED (`meetsTarget = true`, `deterministic = true` ×2 offline, 0 regressions across `cohort75`)
**Date:** 2026-11-22
**Baseline HEAD:** `4d2aa74`

---

## 1. Root Causes Diagnosed (Evidence from `pudding-ew` & `cohort75`)

1. **Sticky `z-index` overwrite (`src/dsl/build-stdir.ts`):**
   - `buildSTDIR` unconditionally forced `nodeLayout.zIndex = 30` on every `position: sticky` node, clobbering explicitly measured CSS `z-index` (`element.style.zi`).
   - On multi-layer scrollytelling sections where sticky graphics sit at `z-index: 1` behind floating narrative cards at `z-index: 2` or `3` (`pudding-ew` `elem_147` `zi:1` vs `elem_149` `zi:2`; `elem_177` `zi:1` vs `elem_194`/`elem_200` `zi:3`), forcing `zIndex: 30` inverted the stacking order (`30 > 3`) and painted charts/ribbons over top of opaque narrative text cards.
   - **General fix:** Preserve `element.style.zi` whenever measured (`element.style?.zi !== undefined ? element.style.zi : 30`). Verified by Test 44 in `src/dsl/build-stdir.test.ts`.
2. **Post-expansion scroll coordinate-system parity (`scripts/demo-run.ts`):**
   - Candidate DOM layout is reconstructed from the post-sweep (`settledGeometry`) coordinate system, whereas `referenceFrames` are captured on a clean reload before lazy chapter expansion.
   - At terminal stop (`progress >= 0.999`), when `refFrame.offsetAdjusted` is set OR `|refFrame.offsetY - settledScrollY| > 10px` (e.g. `pudding-ew`: `34186` vs `34252`, `Δ = 66px`; `lume-land`: `7591` vs `7769`, `Δ = 178px`), align candidate to `settledScrollY ?? maxScroll` while preserving exact `refFrame.offsetY` on height-stable sites (`locomotive`, `howvideo`, `cuberto`, `brittanychiang`, `overreacted` where `Δ <= 1px`).
   - At intermediate stops (`0 < progress < 1`), when lazy DOM growth shifted the stop by more than half a viewport (`|refFrame.offsetY - settledScrollY| > viewport.height * 0.5`, e.g. `pudding-ew` `0.50`: `16333` vs `17126`, `Δ = 793px`; `0.75`: `24500` vs `25689`, `Δ = 1189px`), align candidate to `settledScrollY` so the matching chapter is in view (exact zero delta on all height-stable sites).

---

## 2. Frozen Guardrails & Verification Results

- **Frozen tolerances UNCHANGED:** `MIN_LIFT = 0.25`, `VACUOUS_BASELINE = 0.985`, all layout/occlusion thresholds untouched.
- **Zero site hardcoding:** Pure CSS `z-index` preservation + general `referenceFrames` vs `settledGeometry` coordinate parity.
- **Verification commands:**
  - `npm run typecheck && npm test` → **24/24 suites PASS** (including Test 44 in `src/dsl/build-stdir.test.ts`).
  - `node scripts/stage91-scrollytelling-proof.mjs` → **`runs/stage91-scrollytelling/proof.json`**: **7/7 deterministic ×2 offline**, `zeroFailPreserved = true`, `meetsTarget = true`.

### Before (STAGE89 `93b1a02`) vs After (STAGE91) — `cohort75` ×2 Offline

| Site | STAGE89 (pass/fail/unv/vac) | STAGE91 (pass/fail/unv/vac) | Visual Lifts (0.00 / 0.25 / 0.50 / 0.75 / 1.00) | Det ×2 |
| --- | --- | --- | --- | --- |
| **`pudding-ew`** | FAIL `64/3/0/0` | **FAIL `66/1/0/0`** (`−2 fails`) | `0.8602` / `0.6205→0.6458` / **`0.0432→0.3797` ✓** / `-0.2286` ✗ / **`0.2234→0.7214` ✓** | `true` |
| `brittanychiang` | PASS `63/0/0/0` | PASS `63/0/0/0` (Δ=0) | `0.7543 / 0.7271 / 0.7224 / 0.6898 / 0.6636` | `true` |
| `overreacted` | PASS `36/0/0/0` | PASS `36/0/0/0` (Δ=0) | `0.8726 / 0.8473 / 0.8070 / 0.7958 / 0.7963` | `true` |
| `cuberto` | PASS `84/0/0/0` | PASS `84/0/0/0` (Δ=0) | `0.6692 / 0.8068 / 0.6093 / 0.8001 / 0.7364` | `true` |
| `lume-land` | INCOMPLETE `43/0/0/2` | INCOMPLETE `43/0/0/2` (Δ=0) | `○0.7046 / 0.4787 / 0.4025 / 0.7823 / 0.8751` | `true` |
| `locomotive` | INCOMPLETE `17/0/0/1` | INCOMPLETE `17/0/0/1` (Δ=0) | `○- / 0.3712 / 0.5536 / 0.9920 / 0.7093` | `true` |
| `howvideo` | FAIL `25/1/0/0` | FAIL `25/1/0/0` (Δ=0) | `0.8599 / 0.4756 / 0.5403 / 0.8607 / ✗0.2145` | `true` |

### Honest Residual Report (`pudding-ew` `visual:0.75`)
- At `0.75`, candidate accurately renders both narrative card `elem_261` above the chart AND the captured concreteness chart (`svg-svg-3-s2568900.png`) matching `settledGeometry[0.75]` (`y=25689`).
- However, clean-load `step_0.75.png` (captured at `y=24500` before lazy chart hydration) had an unpainted cream background behind `elem_261` (`y=15px` vs `y=411px`), causing `visual:0.75` to report `lift=-0.2286`. We deliberately refuse to hide captured chart media to game an unhydrated reference frame; `visual:0.75` stays honestly reported as `fail`.
