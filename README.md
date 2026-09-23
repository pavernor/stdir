# OpenCode ST-Research — Spatiotemporal UI Generation

Neurosymbolic pipeline that turns a live, scroll-animated website into React 19 +
Tailwind CSS + GSAP code: a Playwright probe measures the page, a grammar-
constrained LLM proposes **ST-DIR v2** (semantic AST), and a deterministic
lowering compiler locks kinetics to the sensor and emits code.

The artifact supports the manuscript in `docs/PAPER_DRAFT.md`.

## Repository layout

| path | what it is |
|---|---|
| `src/probe/` | Playwright dynamic probe: DOM pruner, dense scroll scrubbing, asset sniffer (fonts + 3D models), Set-of-Marks keyframes |
| `src/dsl/` | ST-DIR v2 types, builder (`build-stdir`) and JSON schema |
| `src/agent/` | LLM extraction prompts, merge (kinetics lock), provider bindings |
| `src/compiler/` | Deterministic lowering to React + Tailwind; `font-scaffold` emits `@font-face` + metric-clone fallbacks |
| `src/eval/` | Instrumentation: KTF_win, KVF, RCI (height + width sweeps), TCA, GBP/GBPem, overflow census |
| `scripts/` | Cohort pipelines: probe/sweep/ablate, direct baseline, R3F proof, 1-command reproduce |
| `runs/bench/` | Reference traces + specs + manifests for the 93-site Awwwards cohort (fonts/screenshots excluded) |
| `runs/bench2/` | Fase 4.6 re-probe (letter-spacing/text-transform capture, 3D models) |
| `runs/eval-v2/` | Aggregated evaluation summaries |
| `docs/` | Manuscript draft, font pipeline ops, R3F proof, agent policy |

## Quickstart

```bash
npm install
npm install --prefix playground        # React/Vite/Tailwind harness used by the evaluator
npm test                               # unit tests
npx tsc --noEmit                       # typecheck
```

## Reproduce the benchmark (1 command)

```bash
npm run reproduce:bench                # default cohort: numa, apc, anveril (det + llm arms)
npm run reproduce:bench -- --sites numa,disko --playground playground-13
```

For each site the script rebuilds both arms from the committed reference traces
(`runs/bench/{slug}/trace.json` + `stdir-llm-raw.json`), then evaluates them with
the full instrument and prints:

```
slug  arm  KVF    KTFwin  RCIh   RCIw   spill390  GBPem  overflow  docH
```

no network access to the original sites is required; the candidate pages are
served and probed locally.

## Other pipelines

```bash
node scripts/bench93.mjs --phase all            # full 93-site cohort: probe → prompts → build → eval → aggregate
BENCH93_OUT_BASE=runs/bench2 BENCH93_REF_BASE=runs/bench \
  node scripts/bench93.mjs --phase probe --shards 8   # refreshed cohort (Fase 4.6)
npm run sweep:fonts                             # font asset sweep for a cohort
npm run ablation:fonts                          # paired font-scaffold ablation
npm run r3f:proof                               # live React-Three-Fiber render of a captured .glb
```

### Produce and run a website (live demo)

```bash
# 1. probe any live URL (or reuse a committed trace)
npx tsx src/probe/run.ts --url https://example.com --out runs/demo/example --channel chrome
# 2. build the ST-DIR spec and lower it to React
npx tsx src/dsl/run.ts --trace runs/demo/example/trace.json
npx tsx src/compiler/run.ts --spec runs/demo/example/stdir.json --out src/generated/example-det
# 3. build + serve + verify (screenshots, console errors) — server stays up
npm run demo:run -- --spec-dir runs/demo/example --slug example-det --suffix "" --port 4190
```

Live-run proofs from this environment (`runs/demo/*/proof/`): `numa` (product
landing, cohort trace), `wearecollins` → `collins-demo` (fresh probe of a site
outside the benchmark), `14islands` (WebGL-canvas hero), `format` (image-card
portfolio). All served pages report zero console errors and document heights
matching the reference traces exactly.

LLM extraction waves follow `docs/AGENT_POLICY.md` (schema-constrained, kinetics
omitted by the model, wave size 4–5 sites per subagent, raw JSON only).

## Key measured results

Fase 4.5 (fonts/GBP, 91 sites) — see `docs/FONT_PIPELINE.md`:

- webfont capture 84/91 reachable sites, 627 files / 25.8 MB; CSSOM family mapping 80/93
- Glyph Box Parity: det 0.768 / llm 0.814 (GBPem 0.784 / 0.825)
- paired font-scaffold ablation (16 sites): GBPem 0.740 → 0.820, text overflow 37.7% → 24.6%
- KVF 0.977 (30,512 samples) both arms; document-height error 0 px (det)

Fase 4.6 (letter-spacing/text-transform capture, width-sweep RCI, direct
baseline, R3F proof) — measured, see `docs/PAPER_DRAFT.md` §4.6:

- tracking is the norm: 63/86 re-probed sites (73.3%) carry letter-spacing, 45 (52.3%)
  text-transform, median |tracking| 0.024em (max 0.40em);
- refreshed arms (instrument v2, case-folded pairing, 1,086 keys): det2 GBP 0.785 /
  GBPem 0.831, llm2 GBP 0.736 / GBPem 0.859; paired capture effect under one
  instrument +0.024 GBPem (31 wins/48 ties/7 losses) det, +0.016 (29/40/17) llm;
  same-visit control restores KVF to 0.993/0.992 (visit drift, not regression);
- direct-to-JSX vision baseline (2 frontier models, 16 paired sites): document-height
  error 55% relative (mean ≈11,000px), GBP 0.30–0.35 vs 0.80+ for the pipeline,
  correspondence-guarded KVF 0 (raw id-collision values are non-evidence: the
  metric's static prior is 0.939);
- width sweep: generated pages are desktop compositions (≈80% horizontal spill at
  390px; RCIw 0.92/0.95) — responsive synthesis is future work;
- living 3D proof: a captured `.glb` (18,560 triangles) renders in React Three Fiber
  with GSAP scroll-driven rotation (`npm run r3f:proof`).

## Licensing / provenance

Only public Awwwards-nominee URLs were probed. Captured fonts, screenshots and 3D
models remain the property of their respective sites and are excluded from this
repository except where needed for the minimal reproduction cohort.