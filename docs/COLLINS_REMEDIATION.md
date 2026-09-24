# COLLINS — Remediation (Pilar 2/3/4 implementation)

**Scope.** Follow-up to `docs/COLLINS_DIAGNOSIS.md`. This document maps each
recurring defect to the algorithmic change that removes it at the pipeline
level (no manual patches of synthesized files), the module that carries the
change, and the regression test that locks it.

Assessment chain (unchanged): sensor v3 → `legacy_bridge.py` → `buildSTDIR` →
`compileReact` → evaluator v3 + LLM critique loop.

---

## 1. Defect → algorithm → module → test

| Defect (diagnosis) | Algorithmic change | Module | Test |
|---|---|---|---|
| F7 stacked player layers (poster `<img>` 90 px above `<video>`) | **Atomic Compound Media Boundary**: a video-bearing custom element (shadow video) is one node; internal chrome/fallback never enters the trace | `stdir-v3/extension/content/01-sensor.js` (`atomicMediaHost`, `mediaMeta`, `walk`) | `src/probe/sensor-atomic.test.ts` |
| Fallback/media duplicates from older traces or pre-hydration DOM swaps | **Atomic Compound Media Coalescing**: media nodes whose settled boxes have true IoU ≥ 0.6 collapse to one canonical node (stream + poster merged); small badges are never swallowed | `src/dsl/media-coalesce.ts`, used by `build-stdir.ts` and `v3-adapter.ts` | `src/dsl/build-stdir.test.ts` (test 1) |
| Kinetics pointing at pruned media nodes | Sanitize tracks whose `targetId` no longer resolves (validation contract) | `build-stdir.ts` | `build-stdir.test.ts` (test 1) |
| Poster/stream contamination across cards | Per-element playback-ID resolution (own src/poster → nearest media descendant → page fallback) | `legacy_bridge.py` (`own_pid`) | bridge `--selftest` |
| F5 box does not expand (scroll-driven `clip-path` frozen) | **Continuous clipPath channel**: per-state clip trajectory, normalized to canonical 4-side `inset()` (calc() evaluated), RDP-simplified, emitted as a scrub track; trigger-driven clips stay discrete | `legacy_bridge.py` (`normalize_inset`, state carry-forward), `build-stdir.ts` (`clipRevealScalar`, `simplifyClipPivots`), `gsap-builder.ts` (`clipPath` mapping) | `build-stdir.test.ts` (tests 2–3) |
| Static `visual.clipPath` froze on the *last* observed value | Initial clip = first observed state; trajectory lives in the kinetics channel | `legacy_bridge.py` | `build-stdir.test.ts` (test 2) |
| Sparse clip data read as "open" → false frozen-reveal | Sample-and-hold in the reference adapter (bridge `zero_inset` twin marks clip→none) | `src/eval/v3-adapter.ts` | evaluator A/B (below) |
| Evaluator blind (KVF 1.000 false positive) | **Diagnostic violations**: `COMPOUND_MEDIA_COLLISION`, `FROZEN_REVEAL_ANOMALY`, `VIEWPORT_ANCHOR_INVERSION`; collision detection over *all* candidate nodes; reference layering suppressed at 0.6 | `src/eval/metrics-v3.ts`, `src/eval/v3-adapter.ts` | `src/eval/metrics-v3.test.ts` (tests 18–20) |
| Candidate pruner dropped modeled nodes (`data-node` divs, 0×0 animation wrappers) | Instrumentation contract: `data-node` nodes are retained regardless of class heuristics; collapsed 0×0 wrappers are transparent | `src/probe/dom-pruner.ts` | `src/probe/pruner-instrumented.test.ts` |
| Candidate trace id mismatch (`elem_N` vs q-path) | Pruner accepts the v3 id alphabet (`.#_-`) so candidate/reference ids match | `src/probe/dom-pruner.ts` | `pruner-instrumented.test.ts` |
| Evaluator could not build C5 components | Copy `kinetics.json` alongside `GeneratedPage.tsx`; candidate node budget aligned with the reference | `src/eval/run.ts` | evaluator run |
| F9 evaluator blind on reveal/viewport channels | Probe captures `clip-path` per scroll state; adapter feeds `clipReveal` and `viewportY` | `src/probe/scroll-sampler.ts`, `src/probe/extractor.ts`, `src/probe/types.ts`, `v3-adapter.ts` | A/B below |
| F10 LLM could not repair anything | **Diagnostic critique loop**: evaluator report → violation list + phase proofs → critique prompt; kinetics/AST lock opens only for violated target ids | `src/agent/feedback.ts`, `src/agent/generator.ts` (`mergeKinetics`, unlocked merge), `src/agent/prompt-templates.ts`, `src/agent/run.ts` (`--feedback`, `--unlock`) | `src/agent/generator.test.ts` (test 6) |
| Media `object-fit` lost | `objectFit` captured on the active video, carried through bridge/DSL, lowered as `object-contain`/`object-cover` instead of a forced cover | sensor, `legacy_bridge.py`, `src/dsl/types.ts`, `build-stdir.ts`, `react-generator.ts`, `schema.json` | `sensor-atomic.test.ts`, `build-stdir.test.ts` |

---

## 2. A/B evidence (COLLINS v3, reference `runs/site/wearecollins/trace-v3.jsonl`)

Both arms are evaluated against the *same* normalized v3 reference trace
(`/tmp` verification run; candidate pruner budget = reference element count).

| Arm | Component | Fidelity v3 | EPR | `COMPOUND_MEDIA_COLLISION` | `FROZEN_REVEAL_ANOMALY` |
|---|---|---|---|---|---|
| OLD | `src/generated/wearecollins-v3` | 0.747 | 0.400 | 4 × fires (video+poster at 100 %, fallback img 87 %, card 99 %) | 4 × fires (static hero/gallery reveal) |
| NEW | `src/generated/wearecollins-v3-newmedia` (new pipeline) | 0.758 | 0.431 | 0 (single canonical `<video>` per box) | 0 (clip scrub channel animates) |

The new page's hero clip is a single `<video>` with merged poster and a
4-pivot GSAP clip track (`inset(0% 10% 15% 10% round 16px)` → `inset(0%)`),
which the candidate probe observes moving; the old page freezes the clip at
the last captured value and stacks poster + video at the same coordinates.

Remaining evaluator findings (alignment inversion, missing neighbors,
`FROZEN_CONTAINER_F6`) are now *reported* instead of being invisible; they are
the intended inputs for the LLM critique round (`stdir-llm --feedback`), not
scoring blind spots.

---

## 3. Running the loop

```bash
# 1. sensor → trace v3 → bridged trace
python3 stdir-v3/pipeline/legacy_bridge.py runs/site/wearecollins/trace-v3.jsonl \
  -o runs/demo/wearecollins-v3/trace.json --meta runs/site/wearecollins/meta.json

# 2. deterministic AST + lowering
npx tsx src/dsl/run.ts --trace runs/demo/wearecollins-v3/trace.json \
  --out runs/demo/wearecollins-v3/stdir.json
npx tsx src/compiler/run.ts --spec runs/demo/wearecollins-v3/stdir.json \
  --out src/generated/wearecollins-v3-media

# 3. evaluate (writes report-v3.json with phase proofs)
EVAL_OUT_DIR=runs/eval-v3 npx tsx src/eval/run.ts \
  --variants wearecollins-v3 --suffix -media \
  --ref-dir runs/demo --spec-ref-dir runs/demo

# 4. diagnostic critique round (opens kinetics only for violated targets)
npx tsx src/agent/run.ts --trace runs/demo/wearecollins-v3/trace.json \
  --provider auto --feedback runs/eval-v3/wearecollins-v3/report-v3-media.json \
  --out runs/demo/wearecollins-v3/stdir-llm.json
```

`report-v3*.json` carries `visualDiffImages` (generated at scroll 0/400/1000)
and `referenceImages`; `src/agent/feedback.ts` merges both into the multimodal
critique message.