# Decisions — Compositional Design Grammars (Tahap A)

Run: `experiments/design-lora-03/grammar-evidence/` · mode `adapt`, profile `marketing`, platform web, destination code.
Timeline matters for honesty: the grammars were **first built without references** (Mobbin MCP was unavailable in
that session) from the user's grammar spec + a lexicon calibrated on the 122 *training* domains; references were
retrieved afterwards and used to (a) confirm, (b) correct, (c) document divergences. Fidelity claim: **adapted,
not measured** — no capture/lower traces exist for any reference.

| Decision | Origin / source | Reason | How to verify |
|---|---|---|---|
| Five grammars as separate DOM/CSS families; `swiss_monograph` = legacy renderer, byte-identical | user spec; `blueprint-compiler.ts` | Published baselines must stay reproducible | `compileBlueprintToHtml(bp,{grammar:'legacy'})` ≡ `compileSwissMonograph(bp)`; 22/22 pages rendered by the last pre-refactor compiler match sha256 |
| Grammar is *inferred from blueprint copy* when the model does not emit `designGrammar` | project-existing (Tahap A has no retrain) | Model never chooses a grammar yet | `design-grammar.test.ts` suite 1; confidence + signals reported |
| Field-weighted lexicon; dataset template strings (`"Practice & Method"`, `"Journal"`, fallback item titles/metas/descriptions, `items[].meta = "01 · <archetype>"`) removed before matching | measured on the TRAIN set (calibration runs) | Template furniture matched the magazine/architecture lexicons and the archetype's own words (circular) | calibration: distribution SWISS 49 / BRUT 42 / DEV 23 / SHOP 6 / MAG 3 on 122 train domains; Cinder Foundry → DEV 12.1 |
| Lexicon matching is always case-insensitive | bug found in calibration | `"Database"`, `"Developers"` never matched without the `i` flag | `scoreGrammars` uses `new RegExp(source,'gi')` |
| Generic / collapsed blueprints never enter a grammar | project-existing (`generic_input` baseline) | That arm must keep measuring what it measured | `design-grammars.test.ts` suite 2 |
| dev: floating pill header; terminal card + spec rows; overview strip; accent-coded bento; spec table; "Start building / View docs" | user spec; Claude (split hero + code card), Supabase/Clerk/Railway (centred hero) | Devtool genre; distinguishes devtool pages from the serif studio sheet | trial renders + 8-Gate QA; Mobbin citations in `references.json` |
| dev: **centred hero variant** when `heroStrategy` is type-led; accent-coloured closing words of the H1 | `observed-image` Supabase/Clerk/Railway → `design-decision` | 3 of 4 dev references centre the hero; the blueprint's own `heroStrategy` now changes the page inside the grammar | `design-grammars.test.ts` suite 5 |
| dev: serif display constrained to Space Grotesk | `design-decision`, **diverges from** `observed-image` Railway (serif) | Inter-industry contrast against the serif studio grammar; reported as `typographySource=grammar_constraint`; Tahap B should let the model decide | `data-display-source` attr; `compile-meta.json` |
| brutalist: bordered-grid header with full-height accent CTA cell | `observed-image` Weavy | Square CTA block at the end of the bar | screenshot `wearecollins.com` |
| brutalist: accent hero field, giant uppercase H1, one word in a solid duotone `<mark>` | `observed-image` Ditto, Leonardo → `design-decision` | Poster signatures | screenshot `wearecollins.com`; suite 1/5 |
| brutalist: inverted colour band with a CSS marquee (duplicated track, `aria-hidden`, reduced-motion pause) | `design-decision` (user spec lists marquee) | Culture/agency rhythm | mobile QA (container clips; items are spans) |
| commerce: announcement/meta row + **centred masthead** | user spec; **diverges from** all four shop references (logo-left bars) | Spec is authoritative; divergence recorded | screenshot `nightkidz.shop` |
| commerce: campaign banner with a ground-coloured copy card; staggered lookbook 7/5/12 with index badge + price line | `observed-image` adidas (banner), H&M (title + price) → `design-decision` (staggered) | `antiUniformGrid` principle vs the uniform 4-col catalog convention | screenshot `nightkidz.shop` |
| magazine: double-rule masthead, lead story + plate + pull-quote rail, numbered index, drop-cap 2-column body | `observed-image` NYT, Quartz | Direct structural match | forced render `superlist.com` (no held-out domain infers MAG) |
| Every override of the model's CTA / accent / display face is logged (`data-*-source`, `compile-meta.json`) and can be disabled (`contextualFallbacks:false`) | project principle (zero-repair evaluation) | The override count is the Tahap B target; silent repair would contaminate the eval | suite 3 |
| No fabricated numbers, prices, dates, policies; all page copy ⊆ blueprint ∪ fixed grammar labels | research-integrity constraint | Generated pages must not invent claims | `assertNoFabricatedCopy` in suites 1–2 |
| H1 size is bounded by the longest word in its column (desktop cap + mobile floor) | bug found by visual inspection ("Infrastructur/e") | `overflow-wrap: break-word` split a word narrower than 13ch | screenshot `vercel.com`; QA `hero_above_fold` |
| Industry eyebrows are human labels ("Developer platform", "Creative agency"), never the archetype token | `observed` in the audit ("01 — MINIMALIST SAAS") | Archetype tokens are schema vocabulary leaking as page copy | suite 1 asserts no `01 — ` / archetype token |
| Diversity metric is report-only, never a per-sample reward | Goodhart (v2 online DPO collapse) | Rewarding "difference" yields random fonts | `design-diversity.ts` has no reward export |

## Tokens (adapted, not measured)
Type: display/body from the blueprint's allowlisted families; dev gets `Geist Mono` for terminal/indices.
Scale: legacy fluid H1 formula (`clamp(min, px/14.4 vw, px)`) with the word-fit cap above. Header heights (design-decision):
`minimal_bar 68 · floating_pill 76 · centered_masthead 136 (104 on ≤640px) · bordered_grid 72 (60 on ≤640px)`.
Containers: dev 1240 · brutalist 1280 · commerce 1200 · magazine 1180. Accent fallback palettes per grammar, chosen by
FNV-1a(brand) so same-grammar sites do not share one accent.

## Breakpoints
≤1100 magazine rail drops below; ≤900 all multi-column grids collapse to one column, nav links beyond the second are
hidden on pill/masthead; ≤640 brutalist nav collapses to brand + CTA, wordmark scales to `92vw / (len·0.64)`.

## States / motion inventory
Links/buttons: hover opacity + 1px lift, `:focus-visible` 2px accent outline. `data-motion` scroll handler identical to
legacy (`parallax_scrub`, `opacity_reveal`, `transform_enter`). Marquee: CSS keyframes, paused under
`prefers-reduced-motion`. No client-side state beyond that (static research renders).

## Unresolved
- `editorial_magazine` has **zero** inferred pages in the held-out v3.1 arm (no journal domain) — verified only by a forced render.
- Reference images: 7/16 saved locally; the rest are citation-only.
- Mobbin capture/lower traces were not taken; motion fidelity is `not-measured` for every reference.
- React/Tailwind exporter (`react-compiler.ts`) and ST-DIR still describe the legacy layout; grammar-aware export is a follow-up.
- Commerce centred masthead diverges from the retrieved references (documented above).

## Addendum — completion pass (20:20–21:07 WIB) and re-audit (21:20–22:55 WIB)

| Decision | Origin / source | Reason | How to verify |
|---|---|---|---|
| Terminal/CLI mock removed from the dev hero; replaced by an architectural spec card with a dedicated schematic frame | research-integrity constraint (stricter than the first pass, which treated the terminal as decoration) | `npx create-<brand>@latest`, "Ready on localhost:3000" are invented commands | `design-grammars.test.ts` asserts no `npx create-`/`localhost:3000`/`Project initialised` |
| Schematic SVG in its own non-overlapping frame instead of a background plate behind the cards | `observed` (plate nodes showed through the spec card) + anti-Goodhart | Avoid diagram-over-text collisions and avoid inflating fold media just to please `log_fold_media` | screenshot `reapi.ai` (grammar) |
| `--on-accent` with WCAG AA contrast on accent surfaces (brutalist `grid-cta` used `--ground` → white on `#ffd21f`) | `observed-image` Weavy/Ditto → bug found by test | Accessibility floor | suite 6 (`contrastRatio >= 4.5`) |
| Word-boundary truncation with ellipsis | `observed` ("…web applica") | Mid-word clipping | suite 6 |
| Intra-grammar hero variants: dev centred stage for AI platforms / reversed light product stage, brutalist split poster for long H1 | **held-out-informed** (chosen after inspecting supabase/reapi/vercel/collins/mimosa renders) | Separate pages that share a grammar | isolated by `heroVariants: 'strategy'` — REPORT §7.5.1: 75–100% of the diversity gain is from the grammar families; these variants add +0.02 on one arm, negative on two |
| `CompileOptions.heroVariants` added; default kept `'content'` for artifact consistency, `'strategy'` recommended before Tahap B | re-audit | A held-out-informed rule must be switchable so its effect is measurable and excludable from the reward loop | `render_grammar.ts --hero-variants strategy`, `diversity_tahap_a_herovariant_ablation.json` |
| `eval_v3_grammar.ts` written; hand-assembled `eval_v3_dpo_offline_grammar.json` replaced | re-audit found craft-v1 = one value broadcast to 21 domains | Every reported cell must be recomputable from artifacts; a constant column is refused | run the script; craft-v1 0.307 (spread 0.504), AGDiv 0.815 |
| REPORT §7.5 twin-pair legacy values corrected (0.019, 0.026; danielkiss↔rewordsai example removed) | re-audit: values did not reproduce from embeddings | — | `verification.json` |

## Addendum 2 — cleanup pass (default flipped to `strategy`, everything re-synced)

| Decision | Origin / source | Reason | How to verify |
|---|---|---|---|
| **Default `heroVariants` = `'strategy'`**; the held-out-informed `content` variants are opt-in only | ablation (75–100% of the gain is from the grammar families; content variants negative on two arms) | A rule that has seen the test set must not be what the reward loop is evaluated against | `render_report_tables.py --section 7.5.1`; `heroVariants=strategy` in every canonical artifact |
| Whole canonical chain re-run with the new default (eval → v3 arm → embeddings → diversity → compare page → report tables) | the previous "complete matrix" measured the `content` default | Artifacts and code must describe the same renderer | `verification.json`: 25/25 diversity arms and 5/5 craft arms recomputed from artifacts |
| `content` opt-in rendered into `rendered/grammar_herovar_content/` (own embeddings) so the ablation stays reproducible; the separate `strategy` render dir + embeddings were deleted as duplicates of the canonical dirs | reproducibility | Two copies of the same renders drift | `render_grammar.ts --rebuild-summary` rebuilds `_summary.json` from disk; `--domains` runs now upsert instead of truncating |
| `render_report_tables.py` added; §7.5 / §7.5.1 tables are generator output | re-audit: hand-typed numbers were wrong three times | Report numbers must come from the JSONs | `python3 experiments/design-lora-03/render_report_tables.py` |
| `craft_attribution.ts` added (replaces a scratch script) | reproducibility | Same | `results_v31/craft_attribution.json` |
| QA gate force-loads requested webfont faces before measuring | two transient `real_fonts_loaded` failures under 3 concurrent jobs on pages that pass in isolation | `document.fonts.ready` can resolve before a slow stylesheet delivers faces | both pages 8/8 after re-render; zero non-generic failures |
| Suite-6 hero-variant assertions rewritten to test the `<section>` class with explicit `heroVariants: 'content'` | the previous assertions matched class names that also occur in the CSS — vacuously true | A test that cannot fail is not evidence | flipping the default no longer leaves them green |
| Interim mistake corrected: my first "fix" of the v3 arm scored a stale render directory (`grammar_v3/v3_dpo_offline`, now deleted) | audit | — | final v3 numbers come from `grammar_v3/v3_dpo_offline_7b` |

## Addendum 3 — output layer (grammar-aware React/Tailwind export, business components, WCAG gates)

| Decision | Origin / source | Reason | How to verify |
|---|---|---|---|
| **One page model, two renderers.** Content, colour strings, seeds, section→kind mapping and the stylesheet live in `page-model*.ts` / `page-build.ts` / `grammar-art.ts` / `grammar-css.ts`; the HTML renderer and the React exporter only decide markup | the old `react-compiler.ts` re-drew the Swiss layout from the blueprint, so every grammar vanished on export; two implementations drift | Parity becomes a property of the build instead of a hope | `design-grammars.test.ts` + `react-grammar.test.ts` (DOM parity node-for-node); `verify-render-identity.ts` proved the HTML refactor lossless: 227/227 byte-identical before anything new was added |
| The export's grammar layer is the renderer's CSS written to `src/styles.css`, with tokens registered in Tailwind `@theme` | `design-decision` | Re-translating 350 lines of grammar CSS into utility classes is exactly the second implementation that drifts; `bg-accent` / `text-ink` / `font-display` still exist for user code | pixel parity HTML vs React build: 5/6 screenshots identical, 1 differs by 1/255 on 0.04% of pixels |
| UA-default parity block contains exactly two rules, **measured** on the HTML preview (`getComputedStyle(a).textDecorationLine`, four grammars) | first version guessed four selectors and drew a spurious underline in the commerce masthead | Preflight removes defaults the preview relied on; only two links actually relied on them | 0-pixel parity after the fix |
| Generated project is buildable by default: `tsconfig.json`, `vite.config.ts` (react + tailwindcss plugins), `tsc --noEmit -p tsconfig.json && vite build` | the old export had neither file: `tsc -b` could not run and Tailwind was never registered | A project that cannot build is not a production path | `npm run react:smoke` — real `npm install` + build |
| Real mobile menu in both renderers (button + `aria-expanded`/`aria-controls`, Escape, click-outside, focus return, close on link) | user requirement; the old headers hid links | Accessibility + the first genuinely interactive header | QA gate `mobile_menu_operable`; smoke: 4/4 pages PASS |
| Business sections `pricing` / `plans`, `faq`, `cta_banner`, `metrics_strip` are optional `layout`/`role` values available in every grammar; FAQ is native `<details>/<summary>` in HTML and an `aria` accordion in React (the one intentional DOM difference) | user requirement; schema stays `design-intent/1.0` | v4 can target a component vocabulary the compiler already enforces | `design-grammars.test.ts` suite 7 (incl. "no invented copy"); parity case "business sections"; real build of `grammar-evidence/fixtures/business-sections.json` |
| Muted text is validated ≥ 4.5:1 against the section background **and** the tinted cards / surface it is also used on; accent-coloured small text uses `--accent-text` (same hue stepped toward the foreground until it clears AA); accent headline words ≥ 3:1 | the new contrast gate found `.card-idx` at 4.11:1 (accent-coloured index on a dark card) and `--muted` only guaranteed 3.5:1 | No single accent can be AA for small text on both white and near-black grounds, so the palette is not the lever | `qa-gates-smoke.ts`: 7/7 grammar pages 10/10 gates |
| QA gates 9–10 apply to grammar pages only; the legacy Swiss renderer keeps its 8 gates | the legacy renderer is a frozen, published baseline | Baselines must stay reproducible | `qa-gates-smoke.ts` asserts the legacy page has exactly 8 |
| Researched apps are served over HTTP in the smoke test; `runBlueprintQa` accepts `{ url }` | Vite emits ES-module scripts, which Chromium refuses over `file://` (CORS, origin `null`) | Production apps are served, not opened from disk | smoke QA on `dist/` 4/4 |
| `addRuntimeShim` provides a no-op `__name` in QA page contexts | tsx/esbuild `keepNames` injects `__name(fn, "name")` into every nested function serialised into `page.evaluate`; the original gates worked around it by hand-inlining loops | The audit gates need real helper functions | all gates run |
