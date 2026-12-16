# ST-DIR → Figma converter

Converts a completed ST-DIR export into a Figma file, with geometry measured from
the rendered app rather than guessed from screenshots.

```bash
# 1. Build the bundle (measures the exported app in Chromium)
npx tsx src/figma/run.ts \
  --app runs/raw-sondaven/app \
  --out runs/raw-sondaven/figma \
  --url https://sondaven.com/ \
  --title "Son Davens"

# 2. Verify it (HTML preview vs app render, or real Figma screenshots via --figma-shots)
npx tsx src/figma/verify.ts \
  --ir runs/raw-sondaven/figma/ir.json \
  --app runs/raw-sondaven/app \
  --out runs/raw-sondaven/figma

#    Or score real Figma get_screenshot PNGs (panel_0.png..panel_N.png) against the app:
npx tsx src/figma/verify.ts \
  --ir runs/raw-sondaven/figma/ir.json \
  --app runs/raw-sondaven/app \
  --figma-shots runs/raw-sondaven/figma/figma-shots

# 3. Serve the bundle, then import the plugin in Figma desktop
npx tsx src/figma/serve.ts --dir runs/raw-sondaven/figma --port 4177
#    Plugins → Development → Import plugin from manifest… → figma/plugin/manifest.json
```

## Pipeline

```text
exported app (app/dist)
  └─► measure.ts      Chromium: rendered box + computed style + active media frame per [data-node]
        └─► build-ir.ts      stdir-figma/0.1 IR (+ assets resolved, +annotations)
              └─► storyboard.ts  one frame per scroll stop, when the page needs it
              └─► emit.ts + font-meta.ts
                    ├─► plugin/  local dev plugin (manifest, code.js, ui.html, optimised assets, .ttf/.otf fonts)
                    └─► mcp-emit.ts → mcp/  batched upload-plan.json + per-panel use_figma scripts
  └─► verify.ts       preview render vs app render, pixel + geometry
```

## Why the exported app, not `trace.json`

`trace.json` rects are captured at the scroll stop where an element was first
observed, so they disagree with the final document position for anything animated.
Measured on `runs/raw-sondaven`: only **86.4%** of elements satisfy
`rect[1] === scrollProgress * maxScroll + state.y`. The exported app renders the
complete page (every element at its final document position), so its boxes are the
geometry to reproduce.

The app is **not** a certified reference: all six `runs/raw-*` exports end in
`VERDICT FAIL` under the strict `verify2` contract (only `--verify-offline` passes).
That is why this converter compares against the app as a rendering of the same code
it converts, and reports its own scores as app-vs-IR — never as fidelity to the
original website.

Reusing the app also means the converter works on any ST-DIR export without a new
probe, and inherits the exporter's font/media localization.

## Two modes

| Mode | When | Output |
|---|---|---|
| `single` | Static page: layout at rest is the page | One frame, full document height |
| `storyboard` | Scroll-driven page: pinned/parallax sections | One frame per scroll stop, laid out side by side |

The mode is chosen automatically. `detectScrollDriven` compares element document
positions at the first and last stop; if more than 5% moved, the page has no single
rest state and a storyboard is built.

Storyboard exists because a single snapshot is not merely imprecise for these pages,
it is meaningless. On `runs/raw-sondaven`, 11 pinned stage wrappers share `y=8991`
in the export; at any real scroll position exactly one is on screen, but a snapshot
at rest stacks all 11 on top of each other.

## Fidelity, measured

Pixel comparison is app-render vs IR-preview at identical absolute scroll offsets,
judged with this repo's own gate (`classifyVisualStep`): absolute floor 0.55 **and**
lift ≥ 0.25 against a measured null baseline (another stop's reference, plus the
static chrome layer). An absolute threshold alone is not evidence — a blank frame
scores 0.71–0.96 against a full gallery, which is how an earlier version of this
converter reported `PASS` for an all-white render.

| Target | Mode | Mean | Worst | Verdict |
|---|---|---|---|---|
| `raw-floema` | storyboard | 0.976 | 0.975 | PASS (3 pass, 2 vacuous) |
| `raw-shopify-winter2026` | storyboard | 0.964 | 0.906 | PASS (5/5) |
| `raw-polpharmabiologics` | storyboard | 0.971 | 0.931 | FAIL (4/5 pass; p3 lift 0.186 vs 0.25) |
| `raw-sondaven` | storyboard | 0.907 | 0.865 | FAIL (3 of 5 stops below lift gate) |
| `raw-197historiasilustradas` | single | 0.983 | 0.983 | VACUOUS (one offset, no baseline) |
| `raw-garonzi1925` | single | 0.916 | 0.916 | VACUOUS (horizontal page, one offset) |

All 6 targets measured at `--viewport 1440x900` on the current converter with the
same settle protocol on both sides. Every target improved over the `5fa1835`
baseline (`raw-polpharmabiologics` rose from 0.935 mean / 3 failed stops to 0.971
mean / 1 failed stop, with panel 1 jumping from 0.928 to 0.998).

`FAIL` on the two storyboard targets is a real result, not a threshold artefact: at
those stops the candidate matches the shared background layer better than it matches
its own reference, which is what a mostly-empty render looks like. `VACUOUS` means the
gate had nothing to compare against (a single offset has no other stop to build a null
baseline from). Neither is reported as a pass.

**2 PASS · 2 FAIL · 2 VACUOUS.** The earlier claim of "6/6 PASS" was produced by an
absolute 0.55 threshold that a blank frame clears; that check has been replaced.

Known wrong output that these scores still allow, verified by opening the images:
`raw-sondaven` panel 3 shows different odometer digits than the app (`94/2/37` vs
`20+/2/37`) because those digits are repainted by scroll history the measurement
cannot replay exactly.

**This is not a Figma measurement.** The plugin cannot run headless, so the check
renders the IR as HTML with the plugin's own mapping rules. It proves the IR carries
the layout; it does not prove Figma's rasteriser agrees. Two things are known to
differ inside Figma and are reported per file:

- **Fonts.** A plugin cannot register a font file. If the captured font is not
  installed, Figma substitutes and text metrics shift. Font files are copied next to
  the plugin so they can be installed first.
- **Blend modes.** `mix-blend-mode` is mapped to Figma blend modes; unsupported
  values are dropped and noted.

## Mapping rules

| Source | Figma |
|---|---|
| Every measured node | Frame at its rendered box, nested by DOM parent |
| `overflow: hidden/clip` | `clipsContent` on the frame |
| Direct text runs | TEXT node, fixed box, measured font metrics, `textAutoResize = NONE` |
| `<img>` / `<video>` / `<canvas>` with a source | IMAGE node (`FILL`/`FIT`), or native SVG vector (`createNodeFromSvg`) for Figma-safe SVGs |
| `background-color` / `background-image` | Solid, `GRADIENT_LINEAR` (`linear-gradient`), or image fill |
| `box-shadow` | `DROP_SHADOW` / `INNER_SHADOW` effects |
| Borders | Stroke; per-side widths when they disagree |
| `border-radius` | `cornerRadius` (clamped to `min(w, h) / 2`) |
| `opacity`, `mix-blend-mode` | `opacity`, `blendMode` |
| Canvas/WebGL / `[data-canvas-frames]` | Active frame at that stop, falling back to probe raster (`shot`, `canvasFrames`) |
| `clip-path` (non-trivial) | Not reproduced; noted per layer |

Every mapping that is not 1:1 writes a note on the node, and `REPORT.md` aggregates
them, so the file documents its own gaps instead of hiding them.

## Asset & font pipeline

Assets are prepared once into `plugin/assets/` and shared by both the local plugin
and the hybrid MCP bundle:

- **Clean SVGs → native vectors.** Standalone SVGs `≤ 128 KB` with explicit
  `viewBox`/`width`, no `<filter>`/`<foreignObject>`/`<image>`, no unresolved CSS
  utility classes (`stroke-current`/`fill-current`), and not used as a CSS
  `background-image` fill are preserved as `.svg` and imported via
  `figma.createNodeFromSvg`. Inline `<svg>` elements resolve `currentColor` to their
  measured CSS hex color before serialisation.
- **Complex / oversized SVGs → rasterised PNG.** SVGs that fail the safety check or
  serve as CSS background fills are rasterised with `rsvg-convert` (falling back to
  ImageMagick), capped at `4096px`.
- **Videos (`.mp4` / `.webm`) → frame-0 stills.** Detected by magic bytes
  (`ftypisom` / EBML) and extracted with `ffmpeg` (JPEG for opaque MP4, PNG for
  potentially alpha-bearing WebM, capped at `4096px`).
- **Non-native & oversized rasters.** AVIF/WebP images check opacity via
  `magick identify -format '%[opaque]'`: opaque images encode to JPEG q92 (5–10×
  smaller than lossless PNG), transparent images encode to PNG. Opaque PNGs above
  1 MB are likewise JPEG-compressed when it saves > 40% bytes. 1×1 GIF tracking
  beacons are skipped, and identical prepared files are deduplicated by SHA-256.
- **Installable fonts + OpenType name mapping.** Captured `.woff2`/`.woff` binaries
  are decompressed into `plugin/fonts/` with their real SFNT extension (`.otf` for
  `OTTO` CFF, `.ttf` for TrueType). `font-meta.ts` parses the binary's `name`
  (`nameID 16/17`, fallback `1/2`) and `fvar` tables in pure TypeScript and writes
  `figmaFamily`/`figmaStyle` into `ir.json` before emission. Both `code.js` and the
  MCP scripts resolve fonts via exact OpenType name first, then normalised fuzzy
  matching against `figma.listAvailableFontsAsync()`, before falling back to Inter.

### Rules learned from failures

- **No layer "lifting".** An earlier version reparented nodes whose box escaped their
  parent's box, to avoid clipping. That reorders paint: on
  `raw-polpharmabiologics` a skewed teal panel ended up above the hero and blanked
  the whole panel (score 0.345). Figma frames only clip when `clipsContent` is true,
  so keeping the DOM parent is both faithful and safer. Escaping boxes are noted.
  Removing the repair improved every other target too (`raw-floema` 0.914 → 0.974,
  `raw-sondaven` 0.870 → 0.897), because the DOM parent is the stacking the browser
  actually painted.
- **One asset plan for all panels.** Each storyboard panel only sees its own band, so
  planning assets per panel dropped every image outside panel 1 (109 → 12 image
  nodes). The union of all panels is planned once.
- **Match the arrival protocol when comparing.** The export keeps moving for ~1s
  after a jump: at `scrollY=16152` on `raw-sondaven` the same page shows a gallery at
  220 ms and an empty background at 1200 ms. Capturing the reference at 220 ms while
  measuring at 1200 ms compared a transient against a settled state and produced a
  fake 0.674. Both sides now wait 1200 ms.
- **Canvas surfaces are only in the trace.** Shopify's hero is a `<canvas>` with no
  `<img src>`; the export renders it live, so there is nothing to measure. The probe
  rasters (`shot`, `canvasFrames`) are used as a fallback, decoded from the run's
  `trace.json` (which lives two directories up from `assets/manifest.json`).
- **A `rect` node must create a rectangle, not a frame.** The plugin originally built
  every non-text, non-image node as a frame, so structural layers arrived as groups
  that can hold children — wrong primitive, and it inflated the frame count. Found by
  executing `code.js` in a VM against a stub API (`figma-plugin.test.ts`), not by
  reading it.

- **Extensions lie about image format.** On `raw-garonzi1925` all 48 files named
  `.jpg` are AVIF (`ftypavif`), and `raw-shopify-winter2026` ships 9 WebP files named
  `.png`. Extension-based detection skipped them, and Figma's `createImage` rejects
  anything that is not PNG/JPEG/GIF — so those layers would have arrived empty.
  `sniffImageFormat` now reads magic bytes and re-encodes whatever is not native.
- **Tag-based special cases are fragile.** The canvas fallback was gated on
  `el.tag === 'canvas'`, but a WebGL canvas re-renders as a plain `<div>` in the
  export (`raw-shopify-winter2026` elem_24), so the guard dropped the hero entirely.
  What identifies a captured surface is the probe raster existing for that exact id.
- **A page can have several DOM roots.** `raw-197historiasilustradas` has 4: a 52px
  header (`opacity: 0.017`) and the 1430×900 body. Taking the first root nested the
  whole page inside that header and the file rendered blank white.
- **Dense rasters are the only truth for some content.** On `raw-sondaven`,
  `elem_117` holds a heading that exists only in `dense-0.png`; every DOM child
  reports `opacity: 0`. The raster replaces its children instead of stacking
  invisible layers.
- **A shared tiny SVG is a texture, not layout.** Four `<img>` elements carried the
  same 4×4 `data:image/svg+xml` URI; stretching it over a 1440×960 box painted a
  sprite full-screen. Detecting the shared URI is what separates a texture from an
  illustration.
- **Never use `elementsFromPoint` for `sr-only` detection.** Hit-testing returns
  empty for every node outside the active viewport (deleting all below-fold text in
  `single` mode) and skips `pointer-events: none` headings (wiping out Shopify's
  194px `elem_29` "Sidekick"). Visually-hidden detection now checks CSS clipping
  only (`clip: rect(0/1px)`, `clip-path: inset(50%/100%)`, `≤ 2px` overflow-hidden
  boxes, or extreme `text-indent`).
- **CSS `@font-face` aliases do not match OpenType `name` tables.** Across all 6
  targets, 13/13 captured fonts had different CSS names than the OpenType family/style
  that Figma Desktop indexes (e.g. CSS `NeueMontreal` vs OpenType
  `PP Neue Montreal SemiBold`, CSS `Seasonsans` vs `Season Sans`, CSS `font` vs
  `Simplon BP Mono`). Reading the binary's `name` and `fvar` tables directly fixes
  both `ir.json` and `plugin/fonts/` 404s in `preview.html`.
- **Do not collapse storyboard union elements by `id`.** Composite
  `[data-canvas-frames]` hosts change their active frame across scroll stops (and
  report `null` when hidden at the bottom of the page). Planning assets across the
  flat list of all stop snapshots (deduplicated by URL) preserves panel 0's hero.
- **Single-line text needs `nowrap` widening under font substitution.** Even
  `white-space: normal` labels (`lines === 1`) wrap and clip against their fixed
  1-line height when Figma substitutes a wider font (66px → 67px on Shopify). Both
  importers widen single-line boxes to natural width and shift `x` for `CENTER`/`RIGHT`.
- **Transparent pass-through slot wrappers break CSS stacking if sorted as `z=0`.**
  ST-DIR pinned slots (`*__slot`) have `z-index: auto` while hosting a `sticky z-[3]`
  child. Sorting siblings by own `zIndex ?? 0` buried `raw-polpharmabiologics` panel
  1's 534×534 graphic underneath a sibling `z-[2]` white section. Propagating the
  child's `zIndex` through non-isolated transparent wrappers (and reading the canvas
  background from `[data-stdir-root="true"]`) lifted panel 1 from `0.928` to `0.998`.

## Testing the plugin and MCP scripts without Figma

`figma-plugin.test.ts` runs both `plugin/code.js` and the generated
`mcp/panel-0.use_figma.js` in a Node VM against a recording `figma` stub (creating
nodes, `appendChild`, `createImage`, `createNodeFromSvg`, `listAvailableFontsAsync`,
and `loadFontAsync`) and asserts layer counts and kinds, parent-relative positions,
text metrics and opacity, `nowrap` alignment widening, native SVG vectors, hidden
layers, clipping, stroke alignment, OpenType/fuzzy font matching, substitution
reporting, missing-asset reporting, and dangling-parent recovery. It also asserts
neither script uses forbidden APIs (`createImageAsync`, `loadAllPagesAsync`, direct
`figma.currentPage` writes).

This proves the importers **run and build the tree the IR describes**. It cannot
prove Figma paints every layer the way the HTML preview does.

## Files

| Path | Role |
|---|---|
| `src/figma/measure.ts` | Chromium measurement of the export (`[data-node]` boxes, styles, active media, CSS `sr-only`) |
| `src/figma/build-ir.ts` | IR construction, asset/inline-SVG resolution, wrapper frames, per-node annotations |
| `src/figma/storyboard.ts` | Scroll-driven detection and multi-panel assembly |
| `src/figma/font-meta.ts` | Pure-TS SFNT OpenType `name` and `fvar` metadata reader |
| `src/figma/emit.ts` | Plugin bundle, smart asset prep (native SVG, `ffmpeg` video stills, opaque JPEG / alpha PNG, SHA-256 dedup), font decompression, report |
| `src/figma/mcp-emit.ts` | Hybrid Figma MCP bundle (`manifest.json`, batched `upload-plan.json`, per-panel `use_figma` scripts) |
| `src/figma/figma-api.ts` | PAT-authenticated Figma REST API CLI (`inspect`, `pull-shots`, `audit` with live Figma rasteriser pixel diff) |
| `src/figma/preview.ts` | IR → HTML with the plugin's mapping rules (verification target) |
| `src/figma/capture.ts` | Shared screenshot capture at fixed offsets |
| `src/figma/verify.ts` | App-vs-IR (or `--figma-shots` real Figma render) pixel and geometry verification |
| `src/figma/plugin-template/` | `code.js` interpreter, `ui.html` progress/report UI |
| `src/figma/figma-converter.test.ts` | Colour parsing, scroll-driven detection, wrappers, `sr-only`, SFNT parser, media sniffing, upload batching |
| `src/figma/figma-plugin.test.ts` | Executes `code.js` and generated `use_figma` scripts against a strict Figma API stub |
| `src/figma/serve.ts` | Localhost static server the dev plugin fetches from |

## Bundle contract

```text
<out>/
  ir.json               the IR (also the audit artifact)
  preview.html          IR rendered as HTML (verification target)
  verification.json     measured scores; never pre-filled
  REPORT.md             counts, fonts, asset optimisations, limits, per-layer annotations
  plugin/
    manifest.json       dev plugin, networkAccess limited to localhost
    code.js             IR → Figma nodes (bitmaps + native SVG vectors + fuzzy font matching)
    ui.html             import button, progress, honest report
    assets/             prepared assets (PNG/JPEG/GIF + Figma-safe native .svg)
    fonts/              installable .ttf/.otf font binaries (decompressed from .woff2)
  mcp/
    manifest.json       hybrid MCP execution plan + font caveat
    upload-plan.json    deduplicated raster batches (<= 8 files / <= 4 MB each) for upload_assets
    panel-N.use_figma.js  self-contained per-panel use_figma script (returns frameId for get_screenshot)
    README.md           3-step MCP runbook
```

Both paths share `ir.json` and `plugin/assets/` because each covers what the other
cannot:

- **Local plugin (`plugin/`)** is the primary path for **custom local OS fonts**
  (Figma MCP cloud runtimes cannot load local `.ttf`/`.otf` files, only built-in and
  Org/Enterprise shared fonts) and for importing large 500+ layer files in one pass.
- **Hybrid MCP (`mcp/`)** requires no local plugin setup, chunks large storyboards
  into small per-panel `use_figma` calls with batched `upload_assets` (native SVGs
  are inlined via `createNodeFromSvg`), and returns `frameId` so `get_screenshot`
  can verify the result through **Figma's own rasteriser**.

## Known limits

- **Limited live-Figma coverage.** Single-panel import, `createImage`, `upload_assets`,
  and `nowrap` widening have been verified in a real Figma file (`raw-shopify-winter2026`
  panel 0); full multi-panel storyboard imports and local `.ttf`/`.otf` installation in
  Figma Desktop still require manual desktop verification.
- Positions are absolute, not auto-layout. Moving one layer does not move neighbours.
- No components, styles or variables are created; the file is not a design system.
- Scroll-driven state that depends on history (odometer digits, pin progress) is
  captured at whatever the measurement path produced; a second visit can differ.
- Scroll-linked motion is not in the file. Storyboard panels are sampled stills, not
  the animation.
- Text boxes are fixed at the measured wrapping (single-line labels widen on font
  substitution, but multi-line edits overflow instead of reflowing).
- `clip-path` shapes, CSS filters and backdrop filters are not reproduced (noted).
- A panel is a 1440×900 crop; content taller than the viewport at that stop is cut,
  exactly as a visitor would see it.
