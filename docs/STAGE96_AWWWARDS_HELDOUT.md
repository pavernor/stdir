# STAGE96 — Awwwards-Class Held-Out Visual Scroll Fidelity Gate

**Status:** CLOSED
**Date:** 2026-11-22
**Baseline HEAD:** `a1673a4` (post-STAGE95)

---

## 1. Objective & Frozen Contract

Elevate the held-out generalization gate beyond documentation sites (`vite.dev`, `hono.dev`) and beyond spill/font-only checks by enforcing **BOTH** gates on **4 visual-heavy, Awwwards-class live sites completely outside `cohort75`**:

1. **Full Visual Scroll Fidelity Contract ×2 (`scripts/demo-run.ts --offline --channel chrome`):** Identical frozen tolerances as `cohort75` (`MIN_LIFT = 0.25` across `0.00 / 0.25 / 0.50 / 0.75 / 1.00`, `VACUOUS_BASELINE = 0.985`, `stabilityThreshold = 0.995`, `layout:*`, `occlusion:*`, `media`, `offline`, `runtime errors`, `reference: frames settled`, deterministic **×2**).
2. **Standalone Production App Multi-Viewport Offline Export (`src/compiler/export-app.ts --build --verify-offline`):** Desktop `1440×900`, Tablet `1024×768`, Tablet `768×1024`, Mobile `390×844` — `0` broken images, `0` bad HTTP, `0` console/page errors, `0` external requests, `scrollWidth <= vw + 2`, `spillRate < 5%`, captured web fonts, deterministic **×2**.

### Probe Parameters
`1440×900`, `--max-elements 600`, `--max-keyframes 80`, `--max-text-length 0`, `--dense-step 25`, `--time-window 6000`, `--time-runs 2`, `--interaction-discover`, `--channel chrome`.

---

## 2. Three Real General Production Bugs Surfaced & Fixed (Zero Site Hardcoding)

Testing unseen Awwwards-class sites immediately surfaced 3 genuine upstream/downstream bugs that affect modern production web apps broadly:

1. **Uncaught `readClickBurst` timeout/navigation aborting `--interaction-discover` (`src/probe/discovery.ts`):**
   - Previously, when clicking a discovered candidate triggered navigation, node detachment, or overlay interception before the capture listener fired, `readClickBurst(page)` rejected uncaught (`Error: Interaction click was not observed`) and crashed the entire probe (surfaced on `resend.com`).
   - Fixed cleanly by catching `readClickBurst` rejections, resetting state if URL changed, recording `stats.navfail += 1`, and continuing the probe honestly.
2. **Duplicate XML `height` attribute on `<svg>` data-URI serialization (`src/dsl/build-stdir.ts`, Test 47):**
   - Previously, height-only SVGs (e.g., `<svg height="22" viewBox="0 0 400 100">` — common in React/Next.js icon/logo components, surfaced on `linear.app`) triggered `!/\swidth=/.test(head)` and injected *both* `width` and `height`, emitting invalid XML (`Attribute height redefined`) that caused Chromium to fail decoding the `<img src="data:image/svg+xml,...">`.
   - Fixed by injecting missing `width` and missing `height` independently; locked by Test 47 in `src/dsl/build-stdir.test.ts`.
3. **Clean-load reference arm freezing before lazy viewport images finish loading (`src/probe/scroll-sampler.ts`):**
   - Previously, after jumping to a scroll stop on a clean load, `captureSettledFrames` froze `rAF`/timers without waiting for newly intersecting `<img loading="lazy">` / Next.js `<Image>` elements to finish fetching and decoding — producing blank reference slots even when the offline candidate rendered the real images crisply (surfaced on `14islands.com` `0.75`).
   - Added `waitForViewportImages(page, 5000)` before `freezePage(page)` (returns in ~1ms when viewport images are already complete; calls `img.decode()` + 450ms reveal settle when lazy images were pending).

---

## 3. Verified Held-Out Results (`runs/stage96-awwwards-heldout/proof.json`)

Executed via `STAGE96_REUSE_PROBE=1 node scripts/stage96-awwwards-heldout.mjs`:

### A. Visual Scroll Fidelity Gate (`demo-run --offline` ×2, Frozen `MIN_LIFT = 0.25`)

| Site | URL | Verdict | Pass / Fail / Unv / Vac | Visual Lifts (`0.00 / 0.25 / 0.50 / 0.75 / 1.00`) | Det ×2 |
| --- | --- | --- | --- | --- | --- |
| `two26` | `https://two26.studio/` | **`PASS`** | **`30 / 0 / 0 / 0`** | `✓0.6936 / ✓0.6322 / ✓0.6105 / ✓0.5003 / ✓0.6149` | `true` |
| `resend` | `https://resend.com/` | **`PASS`** | **`32 / 0 / 0 / 0`** | `✓0.6008 / ✓0.6750 / ✓0.7775 / ✓0.5847 / ✓0.6740` | `true` |
| `14islands` | `https://14islands.com/` | **`PASS`** | **`26 / 0 / 0 / 0`** | `✓0.8383 / ✓0.7175 / ✓0.7600 / ✓0.2945 / ✓0.4172` | `true` |
| `linear` | `https://linear.app/` | `FAIL` (1 residual) | `53 / 1 / 0 / 0` | `✓0.7014 / ✓0.2644 / ✓0.4602 / ✗-0.0015 / ✓0.7670` | `true` |

### B. Standalone App Multi-Viewport Offline Gate (`export-app --build --verify-offline` ×2)

| Site | Export Verdict | Fonts | Media Bundled | Desktop `1440` (broken/bad/err) | Tablet `768` (spill / scrollW) | Tablet `1024` (spill / scrollW) | Mobile `390` (spill / scrollW) | Det ×2 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `two26` | **`PASS`** | `4` | `35 / 35` | `0 / 0 / 0` | `0.0% / 768px` | `0.0% / 1024px` | `0.0% / 390px` | `true` |
| `resend` | **`PASS`** | `10` | `38 / 38` | `0 / 0 / 0` | `0.0% / 768px` | `0.0% / 1024px` | `0.0% / 390px` | `true` |
| `14islands` | **`PASS`** | `2` | `26 / 26` | `0 / 0 / 0` | `0.0% / 768px` | `0.0% / 1024px` | `0.0% / 390px` | `true` |
| `linear` | **`PASS`** | `3` | `20 / 20` | `0 / 0 / 0` | `0.0% / 768px` | `0.0% / 1024px` | `0.2% / 390px` | `true` |

### Summary Metrics
- **Held-Out Visual Scroll Full Strict `PASS`:** **`3/4` (`75%`)** (`two26`, `resend`, `14islands`) with **`0` vacuous** and **`0` unverified** checks across all 4 sites (`19/20` visual stops passing `>= 0.25` lift, `0` layout fails, `0` occlusion fails, `0` media fails).
- **Held-Out Standalone Offline Multi-Viewport Export:** **`4/4` (`100%`)** PASS (`119/119` media localized, `19` web fonts captured, `0.0%` spill on tablet `768`/`1024`, `0.0%–0.2%` spill on mobile `390px`).
- **Determinism ×2:** **`4/4` (`100%`)** on BOTH visual contract and standalone export.
- **Honest residual (`linear` `visual:0.75 = -0.0015`):** `linear.app` renders an entire interactive IDE + issue-list UI directly inside hundreds of nested DOM leaf nodes (`> 1,500` raw DOM nodes), so `--max-elements 600` prunes individual leaf text rows inside the `0.75` issue-list mockup (meanwhile `0.00 / 0.25 / 0.50 / 1.00`, all `26/26` layout checks, occlusion, media, and multi-viewport export PASS). Reported honestly as a genuine element-budget limit without tolerance relaxation.
- **Full Repository Verification:** `npm run typecheck && npm test` — all **24/24** suites PASS (including new Test 47).
