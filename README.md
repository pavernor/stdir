# ST-DIR — Spatiotemporal UI Reconstruction & Compilation

[![CI](https://github.com/pavernor/stdir/actions/workflows/ci.yml/badge.svg)](https://github.com/pavernor/stdir/actions/workflows/ci.yml)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)

Deterministic neurosymbolic pipeline that captures live, scroll-animated, and WebGL-heavy websites into standalone **React 19 + Tailwind CSS + GSAP ScrollTrigger** applications — backed by formal probe contracts (**P1–P8**), post-build invariants (**I1–I6**), multi-viewport verification, a native Rust CLI (`stdir`), and an **Export → Figma** converter.

---

## What It Does

```text
Live URL
  └─► Playwright Dynamic Probe (src/probe/)
        • DOM pruner, adaptive scroll scrub, glide arrival protocol, settled reference frames
        • Asset localization (network + inline base64 @font-face, media, WebGL/canvas frames)
        • Probe-Output Contract Validator (P1–P8: src/probe/trace-contract.ts)
        └─► trace.json + assets/ + screenshots/
  └─► ST-DIR v2 Spec Builder & Invariants (src/dsl/)
        • Anchoring classification (fixed, containing-block, native sticky, locked scroll span)
        • Kinetics synthesis, settled geometry reconciliation, Post-Build Invariants (I1–I6)
        └─► stdir.json (validated against src/dsl/schema.json)
  └─► Deterministic Compiler & Exporter (src/compiler/)
        • React 19 + Tailwind CSS + GSAP ScrollTrigger lowering
        • Standalone Vite app export + offline & multi-viewport visual verification
        ├─► Rust Production CLI (crates/stdir-cli/)
        │     `stdir doctor | probe | export | verify | report` → REPORT.md & REPORT.html
        └─► ST-DIR → Figma Converter (src/figma/)
              Measured Chromium geometry → IR + local plugin bundle + hybrid MCP bundle + PAT audit CLI
```

---

## Prerequisites

- **Node.js** 22+ and **npm**
- **Playwright Chromium** (`npx playwright install chromium`)
- **Optional (proprietary H.264/AAC video codecs):** Google Chrome (used when `--channel chrome` is passed; automatically falls back to bundled Playwright Chromium if not installed)
- **Rust toolchain** (`cargo`, stable) — required only to build the native `stdir` CLI
- **Optional (for `src/figma/` asset & font prep)**: `magick` (ImageMagick), `ffmpeg`, `rsvg-convert`, and `fonttools` (Python) for AVIF/WebP → JPEG/PNG conversion, video frame-0 stills, SVG rasterisation fallback, and `.woff2` → `.ttf`/`.otf` decompression

---

## Quickstart

### 1. Install & Verify

```bash
npm ci
npm --prefix playground install          # React/Vite/Tailwind harness used by evaluator
npm --prefix playground-r3f install      # R3F harness used by scene tests
npx playwright install chromium

npm run typecheck                        # TypeScript strict check (tsc --noEmit)
npm test                                 # 42 TypeScript & Chromium fixture test suites
cargo test --manifest-path crates/stdir-cli/Cargo.toml   # 36 Rust CLI unit tests
```

### 2. One-Command Export via the Rust CLI (`stdir`)

```bash
# Build locally or install globally into ~/.local/bin (works from any directory)
npm run build:cli
# Optional global install: ./scripts/install.sh --install-browsers

./crates/stdir-cli/target/release/stdir doctor

# Capture a live URL → build standalone React/Tailwind/GSAP app → verify → generate reports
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

- **GPU-accelerated WebGL probing**: pass `--gpu-angle gl-egl` (or set `STDIR_GPU_ANGLE=gl-egl`).
- **Reports**: every `export` and `verify` writes both `REPORT.md` and a self-contained `REPORT.html` (embedded Geist Sans/Mono fonts, system light/dark theme, zero network requests). Re-render any existing manifest with `stdir report --manifest <export-manifest.json> --html`.
- **Terminal styling**: follows TTY detection and honours `NO_COLOR` / `CLICOLOR_FORCE` (override with `--color auto|always|never`). `--json` output never emits ANSI escapes.

### 3. Step-by-Step TypeScript Pipeline

```bash
# 1. Probe a live URL (GPU WebGL, dense scroll scan, time arm & interaction discovery)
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

- **Deep WebGL capture (opt-in):** add `--deep-webgl` to step 1 to record, on a separate page, every GLSL shader, the texture/FBO inventory, a per-frame pass log and end-of-frame pixel dumps (`webgl-deep.json`, `WEBGL-DEEP.md`, `assets/webgl/`) for shader-driven sites. The main page is not touched; with the flag off nothing changes at all. See [`docs/STAGE129_DEEP_WEBGL.md`](docs/STAGE129_DEEP_WEBGL.md).

### 4. Convert an Exported App to Figma

Converts a built ST-DIR export (`<app>/dist`) into a measured Figma IR, a **local Figma Desktop plugin** (`plugin/`, supports local `.ttf`/`.otf` fonts), and a **hybrid Figma MCP bundle** (`mcp/`, batched `upload_assets` + per-panel `use_figma` scripts). See [`docs/FIGMA_CONVERTER.md`](docs/FIGMA_CONVERTER.md) for the full contract and honest limits.

```bash
# 1. Measure the exported app in Chromium and emit ir.json + plugin/ + mcp/ + REPORT.md
npm run figma:convert -- \
  --app ./exported-app \
  --out ./exported-app-figma \
  --url https://example.com \
  --title "Example"

# 2. Verify IR layout against the exported app render
npm run figma:verify -- \
  --ir ./exported-app-figma/ir.json \
  --app ./exported-app \
  --out ./exported-app-figma

# 3a. Import via Figma Desktop local plugin (install plugin/fonts/*.{ttf,otf} first for exact typography)
npm run figma:serve -- --dir ./exported-app-figma --port 4177
#     In Figma Desktop: Plugins → Development → Import plugin from manifest… → exported-app-figma/plugin/manifest.json

# 3b. Or import via official Figma MCP (OAuth) using exported-app-figma/mcp/README.md

# 4. Audit & score a live Figma frame against your IR using a Personal Access Token (FIGMA_TOKEN or ./figma_api.key)
npm run figma:inspect -- --file https://www.figma.com/design/<FILE_KEY>
npm run figma:audit -- \
  --file https://www.figma.com/design/<FILE_KEY> \
  --node <NODE_ID> \
  --ir ./exported-app-figma/ir.json \
  --app ./exported-app \
  --out ./exported-app-figma
```

---

## Repository Layout

| Path | Description |
|---|---|
| `src/probe/` | Playwright dynamic probe (`extractor.ts`, `dom-pruner.ts`, `scroll-sampler.ts`, `settled-frames.ts`, `consent-and-fonts.ts`, `page-integrity.ts`, `webgl-intelligence.ts`, `trace-contract.ts` P1–P8, and Chromium fixture suites) |
| `src/dsl/` | ST-DIR v2 spec builder (`build-stdir.ts`), anchoring (`anchoring.ts`), kinetics (`kinetics-builder.ts`), post-build invariants (`invariants.ts` I1–I6), and JSON schema |
| `src/compiler/` | Deterministic lowering to React 19 + Tailwind + GSAP (`react-generator.ts`, `gsap-builder.ts`, `tailwind-mapper.ts`, `font-scaffold.ts`, `export-app.ts`), plus compositional design-intent & blueprint compilers |
| `src/scene/` | Hybrid DOM + WebGL / React Three Fiber `scene-ir/0.1` producer & validator |
| `src/figma/` | Export → Figma converter (`measure.ts`, `build-ir.ts`, `storyboard.ts`, `font-meta.ts`, `emit.ts`, `mcp-emit.ts`, `figma-api.ts`, `verify.ts`, `serve.ts`, `plugin-template/`) |
| `src/eval/` | Strict visual, layout (`±2px`), pin (`±3px`), occlusion, media decode, offline, determinism, and craft-verifier contracts (`MIN_LIFT 0.25`, `VACUOUS_BASELINE 0.985`, `stabilityThreshold 0.995`) |
| `src/agent/` | Schema-constrained LLM extraction prompts & kinetics-locked merge |
| `crates/stdir-cli/` | Native Rust CLI (`doctor`, `probe`, `export`, `verify`, `report`), process-group timeout supervision, Geist terminal/HTML theme (`src/theme.rs`), and embedded SIL OFL 1.1 Geist fonts (`assets/fonts/`) |
| `scripts/` | CLI installer (`install.sh` / `uninstall.sh`), cohort benchmarks, and demo runners |
| `docs/` | Usage guide, measurement contract, Figma converter spec, paper drafts, and stage closure reports |

---

## Verified Benchmarks

All benchmarks enforce frozen strict tolerances (`MIN_LIFT = 0.25`, `VACUOUS_BASELINE = 0.985`, `stabilityThreshold = 0.995`, `spillMax = 5%`, layout `±2px`, pin `±3px`):

| Benchmark | Scope | Result | Reference |
|---|---|---|---|
| **CI Gate** | `npm run typecheck` + `npm test` + `cargo test` | **42 TS suites + 36 Rust CLI tests PASS** | [`.github/workflows/ci.yml`](.github/workflows/ci.yml) |
| **STAGE95 Fresh Cohort** | 6 sites, deterministic ×2 (`lume-land`, `howvideo`, `locomotive`, `brittanychiang`, `overreacted`, `cuberto`) | **6/6 FULL PASS** | [`docs/STAGE95_COHORT_FULL_PASS.md`](docs/STAGE95_COHORT_FULL_PASS.md) |
| **STAGE96 Awwwards Held-Out** | 4 sites (`two26`, `linear`, `resend`, `14islands`), multi-viewport + offline export | **4/4 FULL PASS** (mobile/tablet spill `0.0–0.7%`) | [`docs/STAGE96_AWWWARDS_HELDOUT.md`](docs/STAGE96_AWWWARDS_HELDOUT.md) |
| **STAGE114 Hybrid & Mega-Page** | `sondaven`, `floema` | `sondaven` **26/0 FULL PASS**, `floema` **80/0/0/2** | [`docs/STAGE114_CLOSURE.md`](docs/STAGE114_CLOSURE.md) |
| **STAGE120–126 Stress Wave** | 6 blind held-out sites + smooth-scroll snapshot + glide arrival protocol | Failures cut **68 → 13 (`-80.9%`)**; `matthieugivelet` **43/0**, `switchblade` **43/1/0** | [`docs/STAGE115_120_CLOSURE.md`](docs/STAGE115_120_CLOSURE.md) |
| **Figma Converter (6 exports)** | App-vs-IR pixel & lift gate (`1440×900`) + live Figma PAT audit (`5:8`) | `floema` **0.976** PASS, `shopify` **0.964** PASS (live Figma **0.9957**), `polpharma` **0.971**, `197historias` **0.983** | [`docs/FIGMA_CONVERTER.md`](docs/FIGMA_CONVERTER.md) |

---

## Further Documentation

- [`docs/USAGE.md`](docs/USAGE.md) — Detailed CLI flags, profiles, and troubleshooting
- [`docs/FIGMA_CONVERTER.md`](docs/FIGMA_CONVERTER.md) — Figma converter architecture, asset/font pipeline, hybrid MCP workflow, and known limits
- [`docs/MEASUREMENT_CONTRACT.md`](docs/MEASUREMENT_CONTRACT.md) — Formal visual, layout, pin, and determinism contracts
- [`docs/STAGE127_PAGE_INTEGRITY.md`](docs/STAGE127_PAGE_INTEGRITY.md) — Page integrity guard and P8 probe contract
- [`docs/STAGE129_DEEP_WEBGL.md`](docs/STAGE129_DEEP_WEBGL.md) — Optional deep WebGL capture channel (`--deep-webgl`): design, outputs, limits
- [`docs/PAPER_DRAFT.md`](docs/PAPER_DRAFT.md) & [`docs/PAPER_DESIGN_INTENT.md`](docs/PAPER_DESIGN_INTENT.md) — Research manuscripts
- [`CONTRIBUTING.md`](CONTRIBUTING.md) & [`SECURITY.md`](SECURITY.md) — Contribution guidelines and vulnerability disclosure

---

## Licensing & Provenance

ST-DIR is licensed under the **Apache License, Version 2.0** — see [`LICENSE`](LICENSE) and [`NOTICE`](NOTICE).

- **No third-party site assets in Git:** All unit and integration fixtures in this repository (`fixtures/`, `playground-r3f/public/`) are self-authored synthetic HTML/GLB/PNG assets. Local probe outputs (`runs/`) are gitignored so third-party fonts, screenshots, videos, and 3D models remain outside the public repository.
- **Bundled CLI typography:** Embedded Geist Sans and Geist Mono fonts in `crates/stdir-cli/assets/fonts/` are distributed under the SIL Open Font License 1.1 (`OFL.txt`).
