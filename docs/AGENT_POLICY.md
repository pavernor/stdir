# Agent Policy (durable session rules)

## Subagent model routing

- ALWAYS use `zai-coding-plan/glm-5.3-flash` (Z.AI token plan) for subagents / LLM extraction waves.
- NEVER use `opencode-go/*` models (quota exhausted: "Go usage limit exceeded").
- Fallback order if the Z.AI token plan is unavailable: `alibaba-token-plan/glm-5.3` → `zai/glm-5.3`.
- Direct API keys in `model.env` are dead (Alibaba `sk-sp` 401 expired; Z.AI 429 no balance) — never wire them into pipelines; the provider credentials live in the OpenCode runtime.

## Batch LLM extraction protocol

- Manifest: `runs/bench/_llm-manifest.json` (entries: `{slug, prompt, out}`).
- Wave size: 4-5 sites per subagent, up to 8 subagents in parallel.
- Prompt per site: `/tmp/opencode/prompts93/<slug>.txt` (regenerate with `node scripts/bench93.mjs --phase prompts`).
- Split pending sites into waves with `node scripts/llm-waves.mjs` -> `/tmp/opencode/llm-waves.json` (drops sites whose `out` already exists).
- Subagent writes ONLY the JSON spec to the `out` path; kinetics must be omitted (compiler re-locks them from the sensor).
- After a wave: `node scripts/bench93.mjs --phase build --methods llm` then `--phase eval --methods llm` then `--phase aggregate`.

## Font asset & typography protocol (Fase 4.5)

- Font binaries + reference glyph widths live in `runs/bench/{slug}/assets/` (manifest.json).
- Fast sweep: `node scripts/sweep-fonts-91.mjs --workers 5` (fonts + metrics), or
  `--mode text-widths` to refresh reference Range widths without re-downloading binaries.
- Weight/style repair after heuristic changes: `node scripts/repair-font-meta.mjs`.
- Prompts must include the captured families (export-prompt injects
  "Target authentic web fonts detected"); theme.displayFamily/bodyFamily must equal those.
- Compiler scaffolds fonts automatically (`src/compiler/font-scaffold.ts`):
  captured @font-face + metric-clone fallback (size-adjust/ascent/descent overrides).
- Isolated eval runs: `EVAL_OUT_DIR=runs/eval-fonts BENCH93_SHARD_OFFSET=4 node scripts/bench93.mjs --phase eval --methods det`.
- Font ablation (two arms, paired GBP/overflow): `node scripts/ablation-fonts.mjs --variants <csv> --font-mode off --text-widths-only --aggregate`.

## Fase 4.6 protocol (tracking capture, refreshed cohort, vision baselines)

- Probe now records `style.ls` (letter-spacing px) and `style.tt` (text-transform);
  never strip them from traces — `build-stdir` converts px→em and the compiler
  emits `tracking-[…em]` / case utilities.
- Refreshed cohort (new traces, Fase 4.5 references): `BENCH93_OUT_BASE=runs/bench2
  BENCH93_REF_BASE=runs/bench node scripts/bench93.mjs --phase probe --shards 8`
  then `--phase sync-refs` (copies reference manifest/fonts/raw; preserves fresh
  `models[]`), then `--phase build --gen-suffix 2`, then `--phase eval --gen-suffix 2
  --spec-dir runs/bench2` with `EVAL_OUT_DIR=runs/eval-v2`.
- Legacy-arm re-evaluation MUST rebuild pages from the legacy traces first
  (`--phase build --methods det,llm` with `OUT_BASE=runs/bench`) so the only
  difference between arms is the trace, then eval with `--spec-dir runs/bench`.
- GBP/GBPem now pair case-insensitively (folded keys, median-collapsed); do not
  compare v2 GBP numbers against pre-4.6 reports without noting the instrument
  revision.
- Direct-to-JSX baseline: one vision subagent per (site, model), tool-restricted
  to `read`(5 screenshots) + `write`(1 file), `alibaba-token-plan/qwen3.8-flash`
  and `alibaba-token-plan/deepseek-v4.1-flash`; on HTTP 400 relaunch with ≤2
  concurrent; then `node scripts/build-check-direct.mjs` and the
  `--arm-suffix -direct-{qwen,ds}` eval with `BENCH93_FONT_MODE=off`.
  Protocol: `docs/DIRECT_BASELINE.md`.
- 3D living proof: `npm run r3f:proof` (captured `.glb` → R3F + GSAP scroll);
  artifact: `runs/r3f-proof/`, writeup: `docs/R3F_PROOF.md`.
- One-command reproduction: `npm run reproduce:bench [-- --sites a,b,c]`.