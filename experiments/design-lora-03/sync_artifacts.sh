#!/usr/bin/env bash
# Re-derive EVERY Tahap A artifact from the code in this repo, in dependency order.
#
# Run after any change to src/compiler/{page-model,page-model-types,page-build,grammar-art,grammar-css,
# design-grammars,blueprint-qa}.{ts} or to design-grammar.ts. Everything is sequential on purpose
# (concurrent Playwright + SigLIP jobs contended for the CPU and produced transient
# real_fonts_loaded failures once). ~35–40 min. Stops at the first failing step.
#
#   bash experiments/design-lora-03/sync_artifacts.sh            # full sync
#   bash experiments/design-lora-03/sync_artifacts.sh --measure  # skip renders, re-score + re-measure only
#
# Rules from experiments/AUTOMATION-RULES.md: absolute paths, one log, a pid file, no text-pattern
# process matching.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
EXP="$ROOT/experiments/design-lora-03"
R="$EXP/rendered"
PY="${CRAFT_PYTHON:-$HOME/.cache/opencode-craft-venv/bin/python3}"
LOG="${SYNC_LOG:-/tmp/opencode/sync-artifacts.log}"
MEASURE_ONLY=0
[ "${1:-}" = "--measure" ] && MEASURE_ONLY=1

mkdir -p "$(dirname "$LOG")"
echo $$ > "${LOG%.log}.pid"
exec > >(tee -a "$LOG") 2>&1
step() { printf '\n=== [%s] %s ===\n' "$(date +%H:%M:%S)" "$*"; }

cd "$ROOT"
if [ "$MEASURE_ONLY" -eq 0 ]; then
  step "1/9 v3.1 grammar eval (render + 10-gate QA + craft + SigLIP) -> ablation_v31_grammar"
  npx tsx "$EXP/eval_v31_upgrade.ts" --grammar
  step "2/9 v3_dpo_offline through the grammar compiler -> grammar_v3"
  npx tsx "$EXP/render_grammar.ts" --arm v3_dpo_offline_7b="$R/ablation/v3_dpo_offline_7b" --out "$R/grammar_v3"
  step "3/9 opt-in content hero variants -> grammar_herovar_content"
  npx tsx "$EXP/render_grammar.ts" --hero-variants content --out "$R/grammar_herovar_content" \
    --arm v31_dpo_brief_7b="$R/ablation_v31/v31_dpo_brief_7b" --arm v31_sft_brief_7b="$R/ablation_v31/v31_sft_brief_7b" \
    --arm v31_dpo_upgrade_7b="$R/ablation_v31/v31_dpo_upgrade_7b" --arm ref_v31="$R/ablation_v31/ref_v31" \
    --arm v3_dpo_offline_7b="$R/ablation/v3_dpo_offline_7b"
fi

step "4/9 byte-identity: every rendered page == compile(blueprint) (legacy baseline + grammar corpus)"
npx tsx "$ROOT/scripts/verify-render-identity.ts" --root "$R/ablation_v31/v31_dpo_brief_7b" --root "$R/ablation_v31_grammar" \
  --root "$R/grammar_v3" --root "$R/grammar_herovar_content"

step "5/9 v3_dpo_offline grammar scores (craft-v1 from traces, SigLIP, AGDiv)"
npx tsx "$EXP/eval_v3_grammar.ts" --arm v3_dpo_offline_7b="$R/grammar_v3/v3_dpo_offline_7b" \
  --legacy "$EXP/results/ablation_v3_eval.json" --out "$EXP/results_v31/eval_v3_dpo_offline_grammar.json"

step "6/9 embeddings (DINOv2 + SigLIP; the verifier's own backbones)"
HF_HUB_OFFLINE=1 "$PY" "$ROOT/scripts/embed-design-diversity.py" --out "$EXP/results_v31/embeddings_grammar_compiler.json" \
  --root "$R/ablation_v31_grammar/v31_sft_brief_7b" --root "$R/ablation_v31_grammar/v31_dpo_brief_7b" \
  --root "$R/ablation_v31_grammar/v31_dpo_upgrade_7b" --root "$R/ablation_v31_grammar/ref_v31" \
  --root "$R/grammar_v3/v3_dpo_offline_7b"
HF_HUB_OFFLINE=1 "$PY" "$ROOT/scripts/embed-design-diversity.py" --out "$EXP/results_v31/embeddings_grammar_content.json" \
  --root "$R/grammar_herovar_content/v31_dpo_brief_7b" --root "$R/grammar_herovar_content/v31_sft_brief_7b" \
  --root "$R/grammar_herovar_content/v31_dpo_upgrade_7b" --root "$R/grammar_herovar_content/ref_v31" \
  --root "$R/grammar_herovar_content/v3_dpo_offline_7b"

step "7/9 Inter-Page Design Diversity (canonical + hero-variant ablation)"
A="$R/ablation_v31"; G="$R/ablation_v31_grammar"; V3L="$R/ablation/v3_dpo_offline_7b"; V3G="$R/grammar_v3/v3_dpo_offline_7b"
npx tsx "$EXP/eval_diversity.ts" --name tahap_a \
  --embeddings "results_v31/embeddings_legacy_compiler.json,results_v31/embeddings_grammar_compiler.json" \
  --arm v31_dpo_legacy="$A/v31_dpo_brief_7b" --arm v31_dpo_grammar="$G/v31_dpo_brief_7b" \
  --arm v31_sft_legacy="$A/v31_sft_brief_7b" --arm v31_sft_grammar="$G/v31_sft_brief_7b" \
  --arm v31_upgrade_legacy="$A/v31_dpo_upgrade_7b" --arm v31_upgrade_grammar="$G/v31_dpo_upgrade_7b" \
  --arm ref_legacy="$A/ref_v31" --arm ref_grammar="$G/ref_v31" \
  --arm v3_legacy="$V3L" --arm v3_grammar="$V3G"
C="$R/grammar_herovar_content"
npx tsx "$EXP/eval_diversity.ts" --name tahap_a_herovariant_ablation \
  --embeddings "results_v31/embeddings_legacy_compiler.json,results_v31/embeddings_grammar_compiler.json,results_v31/embeddings_grammar_content.json" \
  --arm v31_dpo_legacy="$A/v31_dpo_brief_7b" --arm v31_dpo_strategy="$G/v31_dpo_brief_7b" --arm v31_dpo_content="$C/v31_dpo_brief_7b" \
  --arm v31_sft_legacy="$A/v31_sft_brief_7b" --arm v31_sft_strategy="$G/v31_sft_brief_7b" --arm v31_sft_content="$C/v31_sft_brief_7b" \
  --arm v31_upg_legacy="$A/v31_dpo_upgrade_7b" --arm v31_upg_strategy="$G/v31_dpo_upgrade_7b" --arm v31_upg_content="$C/v31_dpo_upgrade_7b" \
  --arm ref_legacy="$A/ref_v31" --arm ref_strategy="$G/ref_v31" --arm ref_content="$C/ref_v31" \
  --arm v3_legacy="$V3L" --arm v3_strategy="$V3G" --arm v3_content="$C/v3_dpo_offline_7b"

step "8/9 craft attribution -> craft_attribution.json"
npx tsx "$EXP/craft_attribution.ts" \
  --pair v31_dpo_brief="$A/v31_dpo_brief_7b=$G/v31_dpo_brief_7b" \
  --pair v31_dpo_upgrade="$A/v31_dpo_upgrade_7b=$G/v31_dpo_upgrade_7b" \
  --pair ref_v31="$A/ref_v31=$G/ref_v31"

step "9/9 report §7.5–§7.6 spliced from the JSONs (never by hand)"
python3 "$EXP/render_report_tables.py" > "$EXP/results_v31/report_tables.md"
python3 "$EXP/apply_report_tables.py"
printf '\n=== [%s] sync complete ===\n' "$(date +%H:%M:%S)"
