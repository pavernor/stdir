# STAGE93 — Fluid Tablet Breakpoint (`768px–1279px`) & Held-Out Unseen-Site Generalization Gate

**Status:** CLOSED (`heldout = 6/6`, `desktopGuard = true`, `deterministic = true` ×2 offline, `allPass = true`, `24/24` test suites GREEN)
**Date:** 2026-11-22
**Baseline HEAD:** `0b3e353`

---

## 1. Problems Solved

1. **Eliminated Tablet `scale(0.53)` Shrinking (`768px–1279px`):**
   - `src/compiler/responsive-builder.ts` exports `DESKTOP_BREAKPOINT_PX = 1280` and `computeDesktopBreakpointPx(designWidth)` (caps tablet upper bound at `designWidth` for narrow-desktop specs like `960px` so desktop coordinates never shift).
   - Emits `@media (min-width: 768px) and (max-width: ${desktopBreakpointPx - 1}px)` delivering 1:1 fluid tablet layout (`transform: none`, `padding: 28px 32px`, wrapped flex containers `[data-stdir-container="true"]`, preserved `[data-media-host]` / `[data-canvas-frames]` aspect ratio, readable typography with `>= 14px` body floor).
   - `src/compiler/react-generator.ts` gates desktop GSAP kinetics via `gsap.matchMedia()` to `(min-width: ${desktopBreakpointPx}px)` and sets `data-stdir-viewport-mode` (`"mobile"` / `"tablet"` / `"desktop"`).
   - **Zero Desktop Drift Invariant:** Strictly zero CSS rules match at `>= desktopBreakpointPx` (`>= 1280px` on 1440px sites).
2. **Offline Verifier Multi-Viewport Coverage & Dead-Upstream Sanitization (`src/compiler/export-app.ts`):**
   - `verifyOfflineApp` now verifies Desktop (`1440×900`), Tablet Portrait (`768×1024`), Tablet Landscape (`1024×768`), and Mobile (`390×844`) ×2 deterministically with all external network requests blocked, measuring `viewportMode`, `rootTransform`, `scrollWidth`, `spillRate`, and `medianFontPx`.
   - During live held-out testing on `https://vite.dev/`, `verifyOfflineApp` surfaced a real production edge case: 1 of 49 images on `vite.dev` was an expired upstream Twitter avatar (`pbs.twimg.com/.../voQFcYjY_400x400.jpg`) returning `HTTP/2 404` on the live web itself. `export-app.ts` now inspects `assets/coverage.json` (`unresolved`) and replaces **only** provably dead upstream external URLs (`HTTP 403/404/410/451`) with a transparent inline SVG placeholder while reporting them transparently in `export-manifest.json` (`deadUpstreamMedia`). Reachable unlocalized URLs still fail loudly.

---

## 2. Verification Results (`runs/stage93-heldout/proof.json`)

- **Unit & typecheck:** `npm run typecheck && npm test` → **24/24 suites PASS** (including Test 27 in `src/compiler/react-generator.test.ts`).
- **Held-Out Generalization Gate (`scripts/stage93-heldout-proof.mjs`, 0 sites from `cohort75`):**

| Held-Out Site | Source | Desktop (`1440`) | Tablet `768px` | Tablet `1024px` | Mobile `390px` | Det ×2 | Pass |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `ref-two26` | Held-out trace (364 nodes, 34/34 media) | `brk=0, err=0, ext=0` | `mode=tablet, spill=0.0%, sw=768, fs=16px` | `mode=tablet, spill=0.0%, sw=1024, fs=16px` | `spill=0.0%, sw=390, fs=16px` | `true` | **`true`** |
| `base44-login` | Held-out trace (24 nodes, 1/1 media) | `brk=0, err=0, ext=0` | `mode=tablet, spill=0.0%, sw=768, fs=14px` | `mode=tablet, spill=0.0%, sw=1024, fs=14px` | `spill=0.0%, sw=390, fs=14px` | `true` | **`true`** |
| `bench2-anveril` | Held-out trace (42 nodes) | `brk=0, err=0, ext=0` | `mode=tablet, spill=0.0%, sw=768, fs=20px` | `mode=tablet, spill=0.0%, sw=1024, fs=26px` | `spill=0.0%, sw=390, fs=18.7px` | `true` | **`true`** |
| `bench2-apc` | Held-out trace (45 nodes) | `brk=0, err=0, ext=0` | `mode=tablet, spill=0.0%, sw=768, fs=20px` | `mode=tablet, spill=0.0%, sw=1024, fs=26px` | `spill=0.0%, sw=390, fs=18.7px` | `true` | **`true`** |
| `live-vite-dev` | **Fresh live probe** `https://vite.dev/` (200 nodes, 48/48 media, STAGE90 nav+boxShadow+objectFit ✓) | `brk=0, err=0, ext=0` (1 dead upstream 404 avatar reported in `deadUpstreamMedia`) | `mode=tablet, spill=0.0%, sw=768, fs=16px` | `mode=tablet, spill=0.0%, sw=1024, fs=16px` | `spill=0.0%, sw=390, fs=16px` | `true` | **`true`** |
| `live-hono-dev` | **Fresh live probe** `https://hono.dev/` (64 nodes, 1/1 media, STAGE90 nav+boxShadow ✓) | `brk=0, err=0, ext=0` | `mode=tablet, spill=0.0%, sw=768, fs=16px` | `mode=tablet, spill=0.0%, sw=1024, fs=16px` | `spill=0.0%, sw=390, fs=16px` | `true` | **`true`** |

- **Desktop 0px-Drift Regression Guard (`cohort75` offline contract):**
  - `cuberto`: **`PASS (84/0/0/0)`** — exact 0.0000 drift!
  - `brittanychiang`: **`PASS (63/0/0/0)`** — exact 0.0000 drift!
