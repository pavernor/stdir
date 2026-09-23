# COLLINS — Defect-to-Algorithm Diagnosis

**Scope.** Fase 4.6 follow-up requested as *identification only*: map each visible
defect in the COLLINS reproduction to the pipeline stage and the algorithmic cause.
No pipeline behaviour was changed for this analysis.

**Assessment object.** `https://www.wearecollins.com/` → probe
`runs/demo/wearecollins/trace.json` → ST-DIR `runs/demo/wearecollins/stdir.json` →
component `src/generated/collins-demo/GeneratedPage.tsx` → served page (port 4194)
→ evaluator report `runs/eval-demo/wearecollins/report-demo.json`.

**Instruments used.**

- `scripts/inspect-motion.mjs <url> --scan` — live motion inventory with stable keys
  and a stationary control (separates scroll-linked from time-based movement).
- Targeted Playwright forensics on alignment chains, individual transform properties,
  `matrix3d` values, `overflow` scrollers, and computed `clip-path`/`transition`.
- Trace/spec/render correlation: what the probe stored (`t`, `lm`), what
  `buildSTDIR` emitted (tracks/pivots), what the component rendered.

---

## 1. Defect → stage → cause

| # | Visible defect | Stage | Algorithmic cause |
|---|---|---|---|
| F1 | Hero headline sits left instead of centred; section copy alignment wrong | pruner → DSL → compiler | `text-align` is never captured. `ComputedStyles`/`CompactStyle` and `STDIRTypography` have no alignment field, so the compiler emits default (left) flow alignment. Evidence: live `<h1.head__title>` has `text-align: center` (inherited from `section.head`), 1244px wide at x=98; the rendered `<h1>` is left-aligned at x≈100, a ~372px offset. |
| F2 | Logo placeholder is a square, unlike the 6.2:1 wordmark; header rhythm breaks | compiler (sizing) | Media sizing keeps `width` + `minHeight` only and the placeholder is a 1×1 SVG (`react-generator.ts` void-tag branch), so the intrinsic aspect-ratio is lost and the box renders square. Evidence: trace `elem_0` = `svg` 93×15 at (98,26); rendered `elem_0` = `img` 93×**93**. |
| F3 | Menu icon collapses to a sliver | builder (sizing) | Non-media/card leaf sizing is `{ width }` only (`build-stdir.ts` leaf branch), so captured heights disappear for `button`/`text` leaves. Evidence: trace `elem_1` button 28×18; rendered height 0. |
| F4 | Case-study “video boxes” barely change instead of expanding (rotateX un-tilt) | builder (track extraction) + DSL vocabulary | The 3D transform **is captured and parsed** (`matrix3d` → 2D projection in `matrix.ts`), but `buildTracks` collapses it to a **uniform scale** = mean of column norms (`build-stdir.ts:381`), and `rotate` extraction uses `atan2(b,a)` (Z-rotation only, `:389`). The DSL has no `scaleX/scaleY/rotateX` channel, so a rotateX un-tilt becomes “shrink both axes”. Evidence: reference card 279→453px tall with **width constant** (Δh +211, Δw 0); emitted `scale` 0.822→1.000 → rendered width 362→297 at s=0.4. |
| F5 | Pre-footer/enter-driven expansion is missing or mistimed | probe states → builder → compiler | The reference uses **triggered CSS transitions** (`transition: clip-path 0.8s …` on `.card__inner`) whose geometry change appears between two adjacent dense samples (s=0.4→0.5, then constant). The kinetics model only has continuous scrub pivots, so the builder stretches the change across s=0→0.857 (~4.6k px of scroll). `clip-path` — the property doing the actual reveal — is never captured. |
| F6 | Case-studies shelf does not slide left/right | probe scroll domain → state model | The shelf is a native horizontal scroller (`div.carousel-root.shelf`, `overflow-x: auto`, scrollWidth 3582 vs clientWidth 1440). `detectScroller` only considers vertical scrollers (`scroll-sampler.ts` `overflowY` check), `snapshotStates` records no `scrollLeft`, and the probe never drives horizontal containers: measured scrollLeft stayed `0` across the whole scrub. Horizontal slide is unrepresentable end-to-end. |
| F7 | Hero video box animation entirely absent | pruner (tag policy) + prune budget | The hero media is a custom element with shadow-DOM video (`mux-player`), not plain `<video>`; `MEDIA_TAGS` only whitelists `img/video/picture/canvas/svg/model-viewer` (`dom-pruner.ts`), so it is treated as a generic container and dropped. No `video`/`mux-player` appears in the trace’s tag set. |
| F8 | “Design a future so irresistible…” paragraph missing entirely | pruner (quota/ranking) | The pruner keeps 40 of 491 DOM nodes (`--max-elements 40`) ranked by role score, where each card contributes ~3 nodes. The paragraph loses its quota slot: it is **not present in the trace**, so no later stage — including the LLM — can emit it. |
| F9 | Pipeline reports success on all of the above | evaluator | KVF only sees a 2D projection scalar (mean column norm) plus translation/opacity; alignment, axis distribution, clip-path, trigger semantics and horizontal scroll are unmeasured. Evidence: the visibly-wrong page scores **KVF 1.000 (225 samples), RCI 1.000, docH 0px, KTFwin 0.575**; GBP is `0/0 keys` because the demo site has no sweep-measured `textWidths`; TCA FAILs on a site whose own type scale is 5.54×. |
| F10 | LLM arm cannot repair any of it | prompt + schema + merge | The extraction prompt is trace-grounded and the schema (`src/dsl/schema.json`) has no alignment/3D/clip/scroll fields; `mergeSpecs` re-locks kinetics to the sensor (`generator.ts:328 kinetics: det.kinetics`); and the system prompt forbids inventing elements absent from the trace. The LLM’s output is therefore *faithful to a lossy trace* — structurally incapable of fixing F1–F8. |

## 2. Quantified evidence (one table)

| Signal | Reference (live) | Trace / emitted | Rendered page |
|---|---|---|---|
| Hero alignment | `text-align: center`, h1 1244px @ x=98 | no alignment field | left-aligned @ x≈100 |
| Logo | `svg` 93×15 | rect captured | `img` 93×93 |
| Menu button | 28×18 | rect captured | 28×0 |
| Card expansion | Δh +211, Δw 0 (rotateX 40°→0°) | uniform `scale` 0.822→1 | Δw −65, Δh −83 |
| Expansion timing | `transition: clip-path 0.8s` (enter trigger) | scrub s=0→0.857 | slow continuous grow |
| Shelf slide | `overflow-x: auto`, 3582px track | scrollLeft 0 all scrub | no horizontal motion |
| Hero video | `mux-player` (shadow DOM) Δh 174px | absent from trace | gradient placeholder, static |
| “Design a future…” | present in DOM @ y=2727 | **absent from trace** | not rendered |
| Prune rate | 491 DOM nodes | 40 kept (8.1%) | — |
| Evaluator verdict | — | — | KVF 1.000 · RCI 1.000 · docH 0px · GBP 0/0 |

## 3. Why the LLM still produces messy output

The causal chain is monotone: **sensor vocabulary → AST vocabulary → schema →
prompt evidence → LLM output → compiler → metric**, and every arrow is lossy in the
same dimensions:

1. The trace the LLM receives is a 40-node image of a 491-node page; the copy it
   would need to reproduce is already gone (F8), and the shelf/video/3D/alignment
   geometry was never in it (F4–F7, F1).
2. The ST-DIR schema cannot express the missing concepts, so even a perfect LLM
   cannot emit them; the “do not invent elements” rule keeps it honest to the
   lossy input.
3. The kinetics lock overrides model-proposed motion with sensor motion, so
   screenshot-inferred corrections are discarded by design.
4. The evaluator cannot see the resulting defects (F9), so nothing in the loop
   signals that the output is wrong — the pipeline scores this page 1.000 KVF.

A secondary observation: for sites outside the swept cohort, the font scaffold and
GBP reference set are absent (`GBP 0/0`, `fonts 0+0fb` under the evaluator while
the demo server itself served the captured fonts), so even the typography channel
is silent for fresh sites.

## 4. What a correct algorithm would have to represent (requirements only)

1. **Box/text semantics**: `text-align`, `margin:auto` centring, intrinsic
   aspect-ratio and explicit heights for non-media leaves.
2. **Axis-resolved transforms** (or full matrix tracks): `scaleX/scaleY/rotateX`,
   not a scalar average.
3. **Triggered transitions** as a first-class kinetics kind (threshold + duration +
   easing), distinct from scrub, and capture of reveal channels (`clip-path`).
4. **Scroll containers**: horizontal scrollers and their `scrollLeft`, plus
   user-gesture-driven motion that page scrub cannot see.
5. **Custom elements / shadow-DOM media** in the pruner’s media recognition.
6. **Semantic retention constraints** in pruning (never drop section headings or
   editorial copy) rather than pure score/quota ranking.
7. **Evaluator channels** for alignment, axis distribution, triggers, clip and
   horizontal scroll — otherwise regressions stay invisible and no loop can
   self-correct.