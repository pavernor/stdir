# STAGE90 — Upstream Sensor Precision & CSS Paint Channels

**Status:** CLOSED — ALL 13/13 LIVE CHECKS PASS (`allPass = true`, `deterministic = true`, `npm test` 24/24 green)
**Date:** 2026-11-22
**Baseline HEAD:** `93b1a02`

---

## 1. General Improvements Shipped

1. **Single-axis collapsed wrapper descent (`src/probe/dom-pruner.ts`):** Extended `collapsedWrapper` from `r.width <= 1 && r.height <= 1` to also descend through single-axis collapsed unclipped shells (`<header style="width:100%; height:0; overflow:visible">`) so fixed/absolute top navbars inside zero-height shells are never dropped before traversal.
2. **Header/Nav landmark reservation priority (`src/probe/dom-pruner.ts`):** Expanded `headerLandmarks` to `header, nav, [role="banner"], [role="navigation"]`, increased cap `4 → 16`, ordered top-down by `rect.y`, and promoted immediately after `lockedReserved` so primary chrome survives even ultra-tight element budgets (`maxElements = 20`: `6/6` nav items retained).
3. **Full CSS paint channels (`boxShadow`, `textShadow`, `objectFit`, `objectPosition`) end-to-end:**
   - Recorded sparsely in `src/probe/dom-pruner.ts` (`ComputedStyles`) and `src/probe/extractor.ts` (`CompactStyle`: `bsh`, `tsh`, `of`, `op`), with shadow-elevated surfaces (`boxShadow !== 'none'`) protected in `compositeSurface`.
   - Lowered into `STDIRNode['visual']` in `src/dsl/build-stdir.ts` (`boxShadow`, `textShadow`, `objectFit`, `objectPosition`).
   - Emitted into React inline styles & canonical media host layers in `src/compiler/react-generator.ts`.
4. **Active scrollport retention & initial `scrollOffset` (`src/probe/dom-pruner.ts`, `src/probe/extractor.ts`, `src/probe/types.ts`):** Active scrollports (`overflow: auto|scroll|overlay` with overflow extent) receive a structural score bonus (`+25`) and record sparse non-zero initial `[scrollLeft, scrollTop]` as `scrollOffset`.

---

## 2. Verification Evidence (`runs/stage90-sensor-paint/proof.json`)

- **Typecheck & Unit Tests:** `npm run typecheck` + `npm test` (`24/24` suites, including new Test 26 in `src/compiler/react-generator.test.ts`) PASS.
- **Live Playwright ×2 Proof (`scripts/stage90-sensor-paint-proof.ts`):**
  - `allPass = true`, `deterministic = true` across 2 fresh live browser runs.
  - Zero-height `<header>` nav items captured: **`6/6`** (`Stage90Brand`, `Services`, `Projects`, `About`, `Blog`, `Contacts`) at both normal (`maxElements=120`) and tight (`maxElements=20`) budgets.
  - `nav` `boxShadow`: `"rgba(0, 0, 0, 0.12) 0px 4px 18px 0px"` (trace → spec → React ✓).
  - Elevated transparent-bg card `boxShadow`: `"rgba(15, 23, 42, 0.18) 0px 10px 30px 0px"` (trace ✓).
  - Hero `textShadow`: `"rgba(0, 0, 0, 0.28) 0px 3px 12px"` (trace → spec → React ✓).
  - Cropped `<img>` `objectFit: "cover"` + `objectPosition: "50% 18%"` (trace → spec → React ✓).
  - Pre-scrolled `<aside>` scrollport: `scrollOffset: [0, 72]` (trace ✓).
