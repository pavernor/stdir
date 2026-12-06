# Blind A/B/C Human Evaluation Protocol (`design-lora-03`)

To independently validate automated verifier findings (`craft-v1`, `craft-v2`, `AntiGoodhartReward`) against human aesthetic and usability judgment, this directory provides a zero-dependency blinded evaluation studio.

## Arms Compared (Blinded as Candidate A / B / C)
By default, three arms rendered on the exact same unseen held-out domains are shuffled per `(raterId, domain)` using opaque server-side image tokens (the browser never receives model labels):
1. `base_7b` — Zero-shot `Qwen/Qwen2.5-7B-Instruct`
2. `v2_dpo_online_7b` — Naive Online DPO (high raw verifier score, Goodhart collapse: 100% Gloock, 11.2× scale, 55% items[])
3. `v3_dpo_offline_7b` (or `v31_dpo_offline_7b` after v3.1 eval) — Anti-Goodhart v3 (100% 8-Gate QA, 95%+ items[], 7 fonts, 3 hero strategies)

## Rater Rubric (1–5 Likert + Best/Worst Forced Choice)
For each domain, toggle **Desktop Hero**, **Desktop Full**, and **Mobile 390px**, then judge:
- **1** — Broken, generic template, or visually incoherent.
- **3** — Usable and clean, but repetitive or lacking bespoke identity.
- **5** — Publication-grade bespoke web craft: intentional hierarchy, appropriate palette/typeface, populated showcase, and crisp mobile polish.

## Commands
```bash
# 1) Launch local blind evaluation studio
npm run eval:blind -- --port 8799

# 2) Compute unblinded win-rates, pairwise sign-test p-values, and inter-rater Cohen's kappa
npm run eval:blind -- --summarize
```
Votes are appended to `experiments/design-lora-03/blind-eval/votes.jsonl`.
