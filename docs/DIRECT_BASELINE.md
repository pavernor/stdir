# Direct-to-JSX Vision Baseline

Fase 4.6, review item 1. The ST-DIR thesis needs a *measured* direct-prompting
counterexample: what happens if a frontier vision model is simply asked to turn
the five scroll screenshots into React + Tailwind, with no trace, no Set-of-Marks
and no kinetics lock?

## Protocol

- **Cohort**: the 16-site paired-ablation subset (`runs/eval/ablation-arms.json`),
  i.e. the same sites used for the font-scaffold ablation.
- **Models**: two vision-language models served through the OpenCode provider
  plan (`alibaba-token-plan`): `qwen3.8-flash` (Qwen) and `deepseek-v4.1-flash`
  (DeepSeek). Anthropic/OpenAI credentials in this environment were not usable
  (invalid key / OAuth not permitted), and the raw Z.AI/DashScope API keys in
  `model.env` are exhausted (401 / insufficient balance); the provider-plan
  route is the authenticated one.
- **Input**: exactly the five reference screenshots
  (`runs/bench/{slug}/screenshots/step_{0.0,0.25,0.5,0.75,1.0}.png`). No trace,
  no marks, no reference textWidths, no font binaries.
- **One-shot prompt** (verbatim, issued to a tool-restricted vision subagent that
  may read only the five images and write exactly one file):

  > You are reproducing a website from screenshots, one-shot, with no other
  > information. Step 1: read these five images in order (consecutive scroll
  > positions of the same desktop page, top to bottom): … Step 2: write
  > `src/generated/{slug}-direct-{qwen|ds}/GeneratedPage.tsx` containing a single
  > self-contained React + TypeScript component that recreates the page.
  > Requirements: one default-exported component named `GeneratedPage`, no props;
  > Tailwind CSS utility classes only (Tailwind v4); no external images or
  > assets (no http(s) URLs, no remote `<img src>`) – use CSS gradients, solid
  > colors and inline SVG placeholders; reproduce all visible text content;
  > include the sections seen across all five scroll positions, in order; the
  > code must compile as valid TSX; write only the code into the file.
  > Constraints: use the read tool only on the five image paths, then the write
  > tool exactly once. Do not read, search, or run anything else.

- **Evaluation**: the identical instrument used for the pipeline arms
  (`src/eval/run.ts`) with `--font-mode off` (the baseline gets no captured
  font scaffolding) and suffix `-direct-qwen` / `-direct-ds`. Because the pages
  carry no `data-node` instrumentation, KVF/KTF are re-based on the reference's
  moving elements and RCI/TCA are scored 0 rather than vacuously 1 (see
  `src/eval/run.ts`, Fase 4.6 guards); docH, GBP/GBPem and text overflow are
  measured directly on the rendered pages.

## Audit trail

- generated code: `src/generated/{slug}-direct-qwen|ds/GeneratedPage.tsx`
- (per-site provenance is reconstructable from the prompt above; the generation
  sessions ran inside the OpenCode harness, which does not persist a WSGI-style
  request log in this repo)

## Results

Measured on the 16-site paired subset (`runs/eval-direct/summary-93-direct-{qwen,ds}.json`,
evaluated with `--font-mode off`):

| model | n | KVF (guarded) | KVF raw | KTF raw | GBP | GBPem | docH abs-err | docH rel | spill@390 |
|---|---|---|---|---|---|---|---|---|---|
| qwen3.8-flash | 16 | 0.000 | 0.700 | 0.489 | 0.349 | 0.637 | 10,903px | 55.2% | 10.9% |
| deepseek-v4.1-flash | 16 | 0.000 | 0.655 | 0.393 | 0.304 | 0.649 | 11,128px | 56.4% | 9.9% |

Pipeline arms on the same subset (generic element census for overflow, so the
comparison shares one definition): det KVF 0.992 / GBPem 0.916 / overflow 23.5% /
spill@390 77.0% / docH 0px; llm KVF 0.992 / GBPem 0.921 / overflow 28.8% /
spill@390 89.7% / docH 0px.

The raw (id-collision) kinematic values are **not** evidence of fidelity: on a
dense progress grid a synthetic static candidate with coincident positions scores
0.939 mean on the same raw metric (`runs/eval-v2/static-kvf-floor.json`), because
most reference samples are static. The correspondence-guarded KVF of 0 reflects
that the baseline cannot express element correspondence at all; its real failure
is geometric (55% relative document-height error) and typographic (GBP 0.30–0.35
vs 0.80+ for the pipeline).

The aggregated table is rendered in `runs/eval-direct/summary-93-direct-*.json`
and in `docs/PAPER_DRAFT.md` §4.6.