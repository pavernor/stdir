# ST-DIR — Spatiotemporal UI Reconstruction & Compilation

Deterministic neurosymbolic pipeline that captures live, scroll-animated and WebGL-heavy websites into standalone **React 19 + Tailwind CSS + GSAP ScrollTrigger** applications — backed by formal probe contracts (**P1–P8**), post-build invariants (**I1–I6**), multi-viewport offline verification, and a Rust production CLI (`stdir`).

Research manuscript & stage closure records live in [`docs/`](docs/) (starting with [`docs/PAPER_DRAFT.md`](docs/PAPER_DRAFT.md), [`docs/STAGE114_CLOSURE.md`](docs/STAGE114_CLOSURE.md), and [`docs/STAGE115_120_CLOSURE.md`](docs/STAGE115_120_CLOSURE.md)).

---

## Architecture Overview

```text
Live URL
  └─► Playwright Dynamic Probe (src/probe/)
        • DOM pruner, adaptive dense scroll scrub, settled reference frames & geometry
        • Asset capture (network + inline base64 @font-face, localized media, WebGL/3D intelligence)
        • Probe-Output Contract Validator (P1–P8: src/probe/trace-contract.ts)
        └─► trace.json + assets/ + screenshots/
  └─► ST-DIR v2 Builder & Invariants Engine (src/dsl/)
        • Anchoring classification (fixed, cb-aware, native sticky, lockedSSpan)
        • Kinetics synthesis & settledGeometry reconciliation
        • Idempotent Post-Build Invariants (I1–I6: src/dsl/invariants.ts)
        └─► stdir.json (validated against src/dsl/schema.json)
  └─► Deterministic Compiler & Standalone Exporter (src/compiler/)
        • React 19 + Tailwind + GSAP ScrollTrigger lowering (xPercent/yPercent zeroed)
        • Captured @font-face + metric-clone fallbacks (font-scaffold.ts)
        • Standalone Vite app export + offline/visual multi-viewport verification
  └─► Rust Production CLI (crates/stdir-cli/)
        • `stdir doctor | probe | export | verify | report`
        • Process-group timeout supervision (anti-zombie) + laporan jujur: Markdown `REPORT.md` & `REPORT.html`
```

---

## Repository Layout

| Path | Description |
|---|---|
| `src/probe/` | Playwright probe (`extractor.ts`, `init-script.ts`, `page-integrity.ts`, `determinism.ts`, `scroll-sampler.ts`, `scroll-calibration.ts`, `settled-frames.ts`, `dynamic-media-snapshot.ts`, `compact-builder.ts`, `consent-and-fonts.ts`, `trace-contract.ts` P1–P8, deterministic Chromium fixture suite `probe-fixtures.test.ts`, `determinism.test.ts`) |
| `src/dsl/` | ST-DIR v2 spec builder (`build-stdir.ts`), anchoring (`anchoring.ts`), kinetics (`kinetics-builder.ts`), theme/media (`theme-media.ts`), layout helpers (`layout-helpers.ts`), post-build invariants (`invariants.ts` I1–I6), JSON schema |
| `src/compiler/` | Deterministic lowering to React 19 + Tailwind + GSAP (`react-generator.ts`, `gsap-builder.ts`, `tailwind-mapper.ts`, `font-scaffold.ts`, `export-app.ts`, `scene-builder.ts`) |
| `src/scene/` | Hybrid DOM + WebGL / React Three Fiber `scene-ir/0.1` producer & validator |
| `src/figma/` | Export → Figma converter: measured render (`measure.ts`), IR (`build-ir.ts`), storyboard for scroll-driven pages, local plugin bundle, app-vs-IR verification. See [`docs/FIGMA_CONVERTER.md`](docs/FIGMA_CONVERTER.md) |
| `src/agent/` | Schema-constrained LLM extraction prompts & kinetics-locked merge |
| `src/eval/` | Strict visual, layout (`±2px`), pin (`±3px`), occlusion, media decode, offline & determinism contracts (`MIN_LIFT 0.25`, `VACUOUS_BASELINE 0.985`, `stabilityThreshold 0.995`) |
| `crates/stdir-cli/` | Rust CLI supervising the TypeScript engine (`doctor`, `probe`, `export`, `verify`, `report`); `src/theme.rs` = token warna/tipografi Geist terukur untuk output terminal dan `REPORT.html`; `assets/fonts/` = Geist Sans/Mono (SIL OFL 1.1) yang tertanam |
| `scripts/` | Cohort harnesses (`stage95-cohort-fullpass.mjs`, `stage96-awwwards-heldout.mjs`, `demo-run.ts`, `reproduce-bench.mjs`) |
| `docs/` | Manuscript draft, measurement contract, and stage closure reports (`STAGE72`–`STAGE120`) |

---

## Quickstart

### 1. Install & Verify Local Engine

```bash
npm install
npm install --prefix playground        # React/Vite/Tailwind harness used by evaluator
npm run typecheck                      # TypeScript strict check (tsc --noEmit)
npm test                               # All 26 unit + deterministic Chromium fixture suites
```

### 2. Build & Use the Production Rust CLI (`stdir`)

```bash
npm run build:cli                      # cargo build --release (crates/stdir-cli)
./crates/stdir-cli/target/release/stdir doctor

# One-command live URL → standalone React/Tailwind/GSAP app + offline & visual verification + REPORT.md
./crates/stdir-cli/target/release/stdir export \
  --url https://example.com \
  --out ./exported-app \
  --build \
  --verify-offline \
  --verify-visual \
  --channel chrome

# Or rebuild & verify directly from an existing trace.json
./crates/stdir-cli/target/release/stdir export \
  --trace runs/demo/example/trace.json \
  --out ./exported-app \
  --build \
  --verify-offline \
  --verify-visual
```

Optional global install: `npm run install:cli` (uninstall via `npm run uninstall:cli`).  
GPU-accelerated WebGL probing: pass `--gpu-angle gl-egl` (or set `STDIR_GPU_ANGLE=gl-egl`).

Every `export` and `verify` writes two reports from `export-manifest.json`: `REPORT.md`
(Markdown) and `REPORT.html` (one self-contained file: Geist fonts embedded, light/dark
follows the system, no network requests). `stdir report --manifest <m.json> --html` does
the same for an existing manifest. Terminal colour follows the TTY and honours `NO_COLOR`
/ `CLICOLOR_FORCE`; override with `--color auto|always|never`. `--json` output never
contains ANSI escapes.

### 3. Step-by-Step TypeScript Pipeline

```bash
# 1. Probe a live URL (with GPU WebGL, dense scan, time arm & interaction discovery)
npx tsx src/probe/run.ts \
  --url https://example.com \
  --out runs/demo/example \
  --time-window 1500 \
  --interaction-discover \
  --gpu-angle gl-egl

# 2. Build ST-DIR v2 spec (runs Post-Build Invariants I1–I6 automatically)
npx tsx src/dsl/run.ts --trace runs/demo/example/trace.json

# 3. Lower to React 19 + Tailwind + GSAP
npx tsx src/compiler/run.ts --spec runs/demo/example/stdir.json --out src/generated/example

# 4. Serve & run strict visual + layout + pin + occlusion verification
npm run demo:run -- --slug example --spec-dir runs/demo/example --generated-dir src/generated/example --suffix "" --port 4190
```

---

## Key Verified Benchmarks (Frozen Strict Thresholds)

All benchmarks enforce frozen tolerances (`MIN_LIFT = 0.25`, `VACUOUS_BASELINE = 0.985`, `stabilityThreshold = 0.995`, `streak >= 3`, `spillMax = 5%`, layout `±2px`, pin `±3px`) with zero domain hardcoding:

- **CI Gate**: `Typecheck & Test Suite (26 suites)` + `Rust CLI (stdir-cli)` (18 unit tests) — green on `master`.
- **STAGE95 Fresh Cohort (6 full-pass bench, deterministic ×2)**: **6/6 FULL PASS** (`lume-land 44/0`, `howvideo 26/0`, `locomotive 25/0`, `brittanychiang 63/0`, `overreacted 36/0`, `cuberto 52/0`).
- **STAGE96 Awwwards Held-Out + Multi-Viewport Export (deterministic ×2)**: **4/4 FULL PASS** (`two26 30/0`, `linear 54/0`, `resend 32/0`, `14islands 26/0`; standalone offline export `4/4 PASS`, mobile/tablet spill `0.0–0.7%`).
- **STAGE114 Hybrid & Mega-Page Closure**: `sondaven` `22/8 → 26/0 FULL PASS` (`det=true`); `floema` `62/2 → 80/0/0/2` (honest `worker-canvas` vacuous reporting).
- **STAGE120 Blind Held-Out Stress Wave (6 brand-new URLs, frozen at `STAGE120C`)**:
  - Total fails across the 5 initially completed targets dropped **`68 → 23 (120B) → 13 (120C)` (`-80.9%`)** while eliminating `sybiosme`'s 420s multi-canvas timeout (`TIMEOUT → 40/7` in `334s`, pin 25/25 `0.4px`).
  - `matthieugivelet` `43/18 → 43/0 FULL PASS`, `blue2purple` `31/16 → 45/1` (visual 5/5 + pin PASS), `abatable` `27/19 → 42/3` (layout 25/25 + occlusion 3/3 PASS), `nesilnoble` `38/13 → 42/7` (hero shift `-708,-438 → 0px` + inline base64 `@font-face` extraction), `switchblade` `pin` 14/15 boxes `0px` (GSAP `xPercent/yPercent` zeroing).
  - Full details in [`docs/STAGE115_120_CLOSURE.md`](docs/STAGE115_120_CLOSURE.md).
- **STAGE124 Fresh GPU Re-verification (Pc-D-Alvin NVIDIA A30, `--gpu-angle gl-egl`, one fresh probe per site, strict profile, `--offline`)** — cumulative STAGE121–124 on fresh traces (`403274a`); frozen `STAGE120C` contracts are the baseline:
  - `sybiosme` `40/7/8 → 54/2/0` (pass/fail/unverified): all 9 `interaction:*` checks pass — `auto-0:initial` now anchors on the measured control (`anchorId`; candidate `scopeRatio 0.85` vs `0.69` with the old `transitions[0]` anchor, below the `0.744` gate) — and `stage:elem_3:phase-parity` is `5/5` (last frame `18323px` vs `maxScroll 18293px`, inside the document-end tolerance). At 1024px `<main>` stacks its 12 sections (6 of them full-width 1440px) instead of splitting into 2 columns; tablet spill `0.0%` at 768/1024.
  - `nesilnoble` `42/7/1 → 46/7/0` with the identical 7 failures and visual scores within `±0.02`: 5 WebGL canvas frames recovered (`phase-parity 5/5`), 2 of 5 measured `display:grid` nodes (full-width sections, mixed-width container) no longer forced into tablet columns; tablet spill `0.0%`.
  - `switchblade` `35/2/1 → 39/3/0` (zero STAGE124-attributable change): `visual:0.25` and `pin` unchanged, visual `0.00/0.75/1.00` up (`0.891 → 0.965`, `0.896 → 0.918`, `0.979 → 0.991`), tablet spill `0.0%`. Two open audit questions closed as **pre-existing probe gaps, not regressions**: (1) the site sets `scroll-behavior: smooth`, so the snapshot phase measures `elem_95/96/97` (three `Brand Journey` canvases) and the `elem_15` video before the animated `scrollIntoView` arrives (instrumented run: `scrollY=13400`, target rects at `y=-2822/-2690/-2627/-4078`, empty clips → silent skip) → blank cards and a missing poster, hence the new `media` fail on the shipped mp4's aborted request; (2) the hero canvas spins continuously about its vertical axis, so the newly captured `s=0` frame (`elem_14`, now 3 frames) catches an edge-on instant where STAGE120C's static shot happened to use the `s=3350` frame.
- **STAGE125 Snapshot Scroll Fix (Pc-D-Alvin A30, fresh probes)** — sites with `html { scroll-behavior: smooth }` animated the snapshot phase's `scrollIntoView`/`scrollBy` while the target rect was read immediately, so far targets were measured at the old scroll position and skipped silently; a video inside a `position: fixed` hero translated by scroll could not be reached at all. The snapshot phase now scrolls with `behavior: 'instant'`, returns top-band canvas *and video* targets to `s=0`, and waits for the scroll position and the element box to settle before measuring (Tests 28–29 in `pruner-instrumented`, both failing before the fix):
  - `switchblade` `39/3/0 → 40/2/0` (frozen `STAGE120C`: `35/2/1`): `elem_95/96/97` (three `Brand Journey` canvases) captured, `elem_15` video poster + 3 band frames captured, `media` back to pass; `visual:0.25` and `pin` remain the pre-existing failures. Tablet spill `0.0%`.
  - `sybiosme` `55/3/0` and `nesilnoble` `46/7/0`: media captures identical to the STAGE124 runs (same targets, frames and sizes), so the contract deltas are run-to-run reference variance. Re-run 2× on `master`: `visual:0.75` = `0.874` (fail) / `0.912` (pass) vs `0.860` / `0.915` before — the score sits on the pass boundary and the `static-layer` baseline (built from the reference frames alone) moves between runs (`0.50 → 0.85` at that stop). Contracts `53/3/0` and `53/2/0`.
  - Closed by STAGE126 (the “non-reversing exit” reading was wrong): the hero host is a smoothed scroll state. A large instant jump leaves it at `x=636`; a glide of ≤400px steps restores the fresh-load pose `x=290`. See STAGE126.
- **STAGE126 Arrival protocol (Pc-D-Alvin A30, `--gpu-angle gl-egl`, fresh probes, strict profile, `--offline`)** — every history-dependent move uses one arrival (`glideToScrollProgress`, ≤400px / 60ms; `STDIR_GLIDE_ARRIVAL=0` is the A/B). A partial glide mixed a clean base rect with stale per-stop boxes and made `pin` worse, so the protocol is on every phase. The reference arm keeps its coarse forward hops: ≤400px hops collapsed switchblade's SPA at 0.75 and 1.0. A document that shrinks after arrival (scroll range below 50% of expected) is retried once, then `unstable`, so that visual stop is vacuous rather than a false reference.
  - `switchblade` `40/2/0 → 43/1/0`: `pin` pass (hero settled and arm both `x=290`; the stale jump had left it at `x=636`). `probe: arm-parity` pass (`0/18` judged; 21 restless overlays excluded). `visual:0.25` remains (`score 0.8903`, `lift -0.2395`, was `0.8491 / -0.8493`) — under frozen `MIN_LIFT 0.25`, not relaxed. The remaining gap is composition, not a stale measurement.
  - Bench, same probes, no visual/layout/pin regression vs the STAGE95 full-pass set: `howvideo 27/0`, `cuberto 72/0`. `lume-land` was `56/1` only because raw arm-parity counted 10 growing bubbles and a 14px document-height delta; the corrected check excludes those (isotropic scale above 1.5×, document shell differing only in height) and passes. A candidate-render comparison was tried and withdrawn: it false-failed howvideo (arms already agreed; 11px span shift is compiler drift, which layout/visual own) and a 2.3px switchblade text height.
  - `nesilnoble` raw arm-parity's 4 on-screen deltas were a pointer label (`Nesil`, 3430px, `pointer-events: none`), a noise overlay that moves ~700px in the load window, and a restless svg. The corrected check passes. The other 7 fails (`layout:elem_14`, `layout:elem_53`, visual `0.00–1.00`) are unchanged from STAGE125.
  - Open: `sybiosme` hero letters. Fresh load rests at `y=321`; after the sweep the settled pose is `y=597` (`Δy=-276.2` on both `SYBIOSME` copies, 16 judged). Glide does not restore the intro-settled pose, and the candidate reproduces `597`. `probe: arm-parity` fails on those letters so a stale first view cannot pass layout. Not a bench site; thresholds unchanged. Other fails unchanged (`layout:elem_30`, `visual:0.75`, `visual:1.00`).

---

## Licensing / Provenance

Only public web URLs were probed for research evaluation. Captured fonts, screenshots, and 3D models remain the property of their respective sites and are excluded from this repository except where required for minimal reproduction fixtures.
