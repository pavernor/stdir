# STAGE94 — Upstream Probe Determinism, Progressive Reference Hydration & Inner Scrollport Parity

**Status:** CLOSED (`allPass = true`, `deterministic = true` ×2 live Playwright, STAGE90 13/13 zero-regression, 24/24 test suites GREEN)
**Date:** 2026-11-22
**Baseline HEAD:** `f94cb06`

---

## 1. Root Causes Fixed (Zero Site Hardcoding, Frozen Thresholds Untouched)

1. **Full Web Animations + SVG SMIL freeze (`src/probe/determinism.ts`):**
   - `freeze()` now pauses running Web Animations / CSS `@keyframes` (`document.getAnimations({ subtree: true })`) and SVG SMIL timelines (`svg.pauseAnimations()`) alongside rAF/timers; `unfreeze()` resumes them cleanly.
   - Eliminates false-vacuous `lastStability < 0.995` failures caused by looping decorative CSS/SVG hero animations (`lume.land` class).
2. **Progressive hydration waypoints & post-pump video lock (`src/probe/scroll-sampler.ts`):**
   - On tall scroll targets (`targetDist > viewport.height * 3`), `captureSettledFrames` steps progressively in `<= 2.5 × vh` increments (up to 12 waypoints, `180ms` each) and runs a read-only height re-check so `IntersectionObserver` / `scrollama` lazy charts hydrate cleanly on the clean-load arm (`pudding-ew` `0.75` class), while keeping short pages on the exact `[0.35, 0.7]` fast path.
   - Re-applies `freezeVideosOnPage(page, VIDEO_FREEZE_SEC)` right before `freezePage(page)` (after scroll + synthetic pump) so scroll-triggered video playback stays locked to `VIDEO_FREEZE_SEC` identically to `snapshotDynamicMedia`.
3. **Pre-sweep inner scrollport snapshot/restore (`src/probe/extractor.ts` + `src/probe/scroll-sampler.ts`):**
   - Snapshots all inner `overflow: auto/scroll` elements' `(scrollLeft, scrollTop)` before `preSweepScrollDom` and restores them immediately afterward (before pruning), preventing scroll-spy sidebars (`howvideo` `elem_50`) from leaking `scrollTop = 72px` into `s = 0` initial rects while preserving deliberately pre-scrolled containers (`STAGE90` `scrollOffset`).
   - Persists `videoFreeze: { seekSec: VIDEO_FREEZE_SEC, synchronized: true }` in `src/probe/types.ts` & `src/probe/extractor.ts`.
4. **Synchronized fullscreen video mask guard (`scripts/demo-run.ts`):**
   - When `trace.metadata.videoFreeze?.synchronized === true`, `ambientMaskFor` excludes `<video>` nodes reconstructed deterministically via `canvasFrames` and refuses to paint a blackout mask covering `>= 90%` of the viewport (which previously erased all foreground hero typography and forced `score=1, null=1` `VACUOUS` on `locomotive` `0.00`). Legacy traces keep exact 0.0000 zero-delta behavior.

---

## 2. Verification Results (`runs/stage94-probe-determinism/proof.json`)

- `npm run typecheck && npm test` → **24/24 suites PASS** (including `src/probe/scroll-scroller.test.ts`).
- `npx tsx scripts/stage94-probe-determinism-proof.ts` (×2 live Playwright):
  - `rf0Stability = 1.0000` (`allRefStable = true`, 5/5 settled despite CSS `@keyframes` + SVG SMIL hero loops)
  - `tocTopY = 980px` (`sidebarResetClean = true`, exact 0px drift after scroll-spy pre-sweep)
  - `darkChartRatio75 = 0.332` (`lazyChartHydratedAt75 = true` via progressive waypoints)
  - `videoFreezeSynced = true`, `deterministic = true`, `allPass = true`.
- `npx tsx scripts/stage90-sensor-paint-proof.ts` → **13/13 checks PASS**, `deterministic = true` (zero regression on STAGE90 `scrollOffset`).
