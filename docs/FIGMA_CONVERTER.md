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

# 2. Verify it (renders the IR and compares against the app render)
npx tsx src/figma/verify.ts \
  --ir runs/raw-sondaven/figma/ir.json \
  --app runs/raw-sondaven/app \
  --out runs/raw-sondaven/figma

# 3. Serve the bundle, then import the plugin in Figma desktop
npx tsx src/figma/serve.ts --dir runs/raw-sondaven/figma --port 4177
#    Plugins → Development → Import plugin from manifest… → figma/plugin/manifest.json
```

## Pipeline

```text
exported app (app/dist)
  └─► measure.ts      Chromium: rendered box + computed style per [data-node]
        └─► build-ir.ts      stdir-figma/0.1 IR (+ assets copied, +annotations)
              └─► emit.ts    plugin bundle (manifest, code.js, ui.html, assets, fonts)
                    └─► storyboard.ts  one frame per scroll stop, when the page needs it
  └─► verify.ts       preview render vs app render, pixel + geometry
```

## Why the exported app, not `trace.json`

`trace.json` rects are captured at the scroll stop where an element was first
observed, so they disagree with the final document position for anything animated.
Measured on `runs/raw-sondaven`: only **86.4%** of elements satisfy
`rect[1] === scrollProgress * maxScroll + state.y`. The exported app is the artifact
that already passed rendering, so its boxes are the geometry to reproduce.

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
using this repo's visual-diff contract (`MIN_ABSOLUTE_SCORE = 0.55`).

| Target | Mode | Panels | Mean | Worst | Verdict |
|---|---|---|---|---|---|
| `raw-floema` | storyboard | 5 | 0.974 | 0.965 | PASS |
| `raw-shopify-winter2026` | storyboard | 5 | 0.964 | 0.906 | PASS |
| `raw-197historiasilustradas` | single | 1 | 0.744 | 0.744 | PASS |
| `raw-garonzi1925` | single | 1 | 0.737 | 0.737 | PASS |
| `raw-sondaven` | storyboard | 5 | 0.897 | 0.855 | PASS |
| `raw-polpharmabiologics` | storyboard | 5 | 0.947 | 0.924 | PASS |

All measured with `--viewport 1440x900`, 1200 ms arrival wait on both sides, frozen
`MIN_ABSOLUTE_SCORE = 0.55`. Re-run any row with `run.ts` + `verify.ts` above.

The remaining gap is not placement: text shaping, image resampling and missing-font
substitution differ between Chromium and the preview.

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
| `<img>` / `<video>` / `<canvas>` with a source | IMAGE node, `FILL`/`FIT` from `object-fit` |
| `background-color` / `background-image` | Solid or image fill |
| Borders | Stroke; per-side widths when they disagree |
| `border-radius` | `cornerRadius` |
| `opacity`, `mix-blend-mode` | `opacity`, `blendMode` |
| Canvas/WebGL with no DOM paint | Probe raster (`shot`, `canvasFrames`) as an image fill |
| `clip-path` (non-trivial) | Not reproduced; noted per layer |

Every mapping that is not 1:1 writes a note on the node, and `REPORT.md` aggregates
them, so the file documents its own gaps instead of hiding them.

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

## Testing the plugin without Figma

`figma-plugin.test.ts` runs the generated `plugin/code.js` in a Node VM with a
recording `figma` stub (creating nodes, `appendChild`, `createImage`, a
`loadFontAsync` that only knows Inter) and asserts what it built: layer counts and
kinds, parent-relative positions, text metrics, hidden layers, clipping, stroke
alignment, font substitution reporting, missing-asset reporting, and dangling-parent
recovery. It also asserts the file uses none of the forbidden APIs
(`createImageAsync`, `loadAllPagesAsync`, direct `figma.currentPage` writes).

This proves the plugin **runs and builds the tree the IR describes**. It cannot prove
Figma paints it the way the HTML preview does.

## Files

| Path | Role |
|---|---|
| `src/figma/measure.ts` | Chromium measurement of the export (`[data-node]` boxes + computed style) |
| `src/figma/build-ir.ts` | IR construction, asset resolution, per-node annotations |
| `src/figma/storyboard.ts` | Scroll-driven detection and multi-panel assembly |
| `src/figma/emit.ts` | Plugin bundle, asset normalisation (WebP/AVIF → PNG, 4096px cap), report |
| `src/figma/preview.ts` | IR → HTML with the plugin's mapping rules (verification target) |
| `src/figma/capture.ts` | Shared screenshot capture at fixed offsets |
| `src/figma/verify.ts` | App-vs-IR pixel and geometry verification |
| `src/figma/plugin-template/` | `code.js` interpreter, `ui.html` progress/report UI |
| `src/figma/figma-converter.test.ts` | Colour parsing, scroll-driven detection, storyboard assembly, preview nesting |
| `src/figma/figma-plugin.test.ts` | Executes `code.js` against a Figma API stub and asserts the built tree |
| `src/figma/serve.ts` | Localhost static server the dev plugin fetches from |

## Bundle contract

```text
<out>/
  ir.json               the IR (also the audit artifact)
  preview.html          IR rendered as HTML (verification target)
  verification.json     measured scores; never pre-filled
  REPORT.md             counts, fonts, limits, per-layer annotations
  plugin/
    manifest.json       dev plugin, networkAccess limited to localhost
    code.js             IR → Figma nodes, progress + failure list
    ui.html             import button, progress, honest report
    assets/             every bitmap the file needs (PNG/JPEG/GIF only)
    fonts/              captured font files, for manual installation
```

The plugin is a **local development plugin** on purpose: a measured page is hundreds
to thousands of layers, which does not fit an MCP tool-call payload (50k characters),
and a plugin can import it in one pass with progress and a failure list.

## Known limits

- Positions are absolute, not auto-layout. Moving one layer does not move neighbours.
- Scroll-linked motion is not in the file. Storyboard panels are sampled stills, not
  the animation.
- Text boxes are fixed at the measured wrapping; editing a long string overflows
  instead of reflowing.
- `clip-path` shapes, CSS filters and backdrop filters are not reproduced (noted).
- A panel is a 1440×900 crop; content taller than the viewport at that stop is cut,
  exactly as a visitor would see it.
