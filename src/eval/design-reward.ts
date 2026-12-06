/**
 * Anti-Goodhart Composite Design Reward (`design-intent/3.0`).
 *
 * Explicitly closes every reward-hacking loophole empirically discovered in `design-lora-02`:
 *   1. Hard QA floor: failing ANY of the 8 runtime QA gates (including `real_fonts_loaded` on BOTH
 *      display & body, `scroll_stops_accurate`, `hero_above_fold`, `zero_mobile_overflow`) caps total
 *      reward at <= 0.25 regardless of SigLIP visual embeddings.
 *   2. Content completeness (blocks `log_median_gap` deletion exploit): heavily penalizes empty
 *      `items[]` on showcase/gallery sections, missing/truncated subcopy, or hero-headline brandName.
 *   3. Bounded typographic discipline (blocks runaway `11.2x` scale exploit): rewards 4.0x–8.0x
 *      scale contrast and PENALIZES overshoot > 8.5x, non-allowlisted body/display fonts, or >6 sizes.
 *   4. Capped structural + multi-stop visual craft (blocks overshooting `ref_v2` via single-frame hacks):
 *      caps `craft-v1 full` credit at 0.72 and uses multi-stop `siglip_full` across the entire page.
 *   5. Archetype & batch diversity regularization (blocks RLHF monoculture onto `#0a0a0a + Gloock`):
 *      validates canonical strategy enums and penalizes over-represented font/strategy/surface collapse
 *      during Stage 3 Online DPO pair construction.
 */
import { isMetaCopyLeak, type DesignBlueprint } from '../compiler/blueprint-compiler.js';
import type { BlueprintQaReport } from '../compiler/blueprint-qa.js';

export const V3_ALLOWLIST_FONTS = new Set([
  'gloock',
  'crimson pro',
  'young serif',
  'noto serif display',
  'big shoulders',
  'work sans',
  'space grotesk',
  'syne',
  'geist mono',
  'dm mono',
  'jetbrains mono',
]);

export const CANONICAL_HERO_STRATEGIES = new Set([
  'monumental_type_stage',
  'asymmetric_split',
  'full_bleed_overlay',
  'editorial_index',
  'full_bleed_media',
]);

const DANGLING_END_RE = /\b(?:and|or|of|to|in|on|with|for|the|a|an|that|which|how|where|when|from|by|as)$/i;
const PLACEHOLDER_ITEM_RE = /^(?:study|project|item|work|feature|card|pavilion)\s*[#0-9]+$/i;

export interface RewardBatchContext {
  /** Relative frequency (0..1) of this candidate's displayFamily in the rollout pool. */
  displayFontFreq?: number;
  /** Relative frequency (0..1) of this candidate's heroStrategy in the rollout pool. */
  heroStrategyFreq?: number;
  /** Relative frequency (0..1) of this candidate's surfaceMode in the rollout pool. */
  surfaceModeFreq?: number;
}

export interface DesignRewardInput {
  blueprint: DesignBlueprint;
  qa: BlueprintQaReport;
  craftV1Full: number;
  craftV2SiglipFull: number;
  batchContext?: RewardBatchContext;
}

export interface DesignRewardBreakdown {
  total: number;
  qaHardPassed: boolean;
  cappedByQa: boolean;
  components: {
    contentScore: number;
    typeDisciplineScore: number;
    craftScore: number;
    briefDiversityScore: number;
  };
  diagnostics: {
    hasShowcaseSection: boolean;
    showcaseItemsCount: number;
    populatedSubcopyRatio: number;
    scaleRatio: number;
    bothFontsAllowlisted: boolean;
    bothFontsLoaded: boolean;
    heroStrategyCanonical: boolean;
    penalties: string[];
  };
}

function clamp01(v: number): number {
  return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0;
}

function round4(v: number): number {
  return Math.round(v * 10000) / 10000;
}

export function computeAntiGoodhartReward(input: DesignRewardInput): DesignRewardBreakdown {
  const { blueprint: bp, qa, craftV1Full, craftV2SiglipFull, batchContext } = input;
  const penalties: string[] = [];

  const sections = bp.composition?.sections ?? [];
  const hero = sections[0];

  // 1) Content completeness score (blocks deleting items[] or subcopy to game log_median_gap!)
  const showcaseSecs = sections.filter(
    (s) => s.role === 'showcase' || s.role === 'gallery' || s.layout === 'staggered_bento' || s.layout === 'editorial_index',
  );
  const hasShowcaseSection = showcaseSecs.length > 0;
  let validItemsCount = 0;
  let describedItemsCount = 0;
  for (const s of showcaseSecs) {
    for (const it of s.items ?? []) {
      const title = String(it?.title ?? '').trim();
      const desc = String(it?.description ?? '').trim();
      if (title.length >= 3 && !isMetaCopyLeak(title) && !PLACEHOLDER_ITEM_RE.test(title)) {
        validItemsCount += 1;
        if (desc.length >= 16 && !isMetaCopyLeak(desc)) describedItemsCount += 1;
      }
    }
  }

  let showcaseCredit = 0.0;
  if (!hasShowcaseSection) {
    // Pages without a showcase still get partial credit if they have >=4 rich sections, but slightly less than full showcase
    showcaseCredit = sections.length >= 4 ? 0.65 : 0.3;
  } else if (validItemsCount >= 3 && describedItemsCount >= 2) {
    showcaseCredit = 1.0;
  } else if (validItemsCount >= 2) {
    showcaseCredit = describedItemsCount >= 1 ? 0.8 : 0.6;
  } else {
    showcaseCredit = 0.0;
    penalties.push('empty_showcase_items');
  }

  const cleanSubCount = sections.filter((s) => {
    const sub = String(s.subcopy ?? '').trim();
    return sub.length >= 16 && !isMetaCopyLeak(sub) && !DANGLING_END_RE.test(sub);
  }).length;
  const populatedSubcopyRatio = sections.length > 0 ? cleanSubCount / sections.length : 0;
  if (populatedSubcopyRatio < 0.75) penalties.push('sparse_or_truncated_subcopy');

  const brand = String(bp.brandName ?? '').trim();
  const heroHl = String(hero?.headline ?? '').trim();
  const brandOk = brand.length >= 2 && !isMetaCopyLeak(brand) && brand.toLowerCase() !== heroHl.toLowerCase();
  const artClean = typeof bp.artDirection === 'string' && bp.artDirection.trim().length >= 24 && !isMetaCopyLeak(bp.artDirection);
  if (!brandOk) penalties.push('missing_or_headline_brandName');
  if (!artClean) penalties.push('dirty_or_empty_artDirection');

  const contentScore = clamp01(0.55 * showcaseCredit + 0.25 * populatedSubcopyRatio + 0.20 * ((brandOk ? 0.5 : 0) + (artClean ? 0.5 : 0)));

  // 2) Bounded typographic discipline score (rewards 4.0x–8.0x; PENALIZES runaway >8.5x & unallowlisted body/display!)
  const typo = bp.theme?.typography;
  const dispFam = String(typo?.displayFamily ?? '').trim().toLowerCase();
  const bodyFam = String(typo?.bodyFamily ?? dispFam).trim().toLowerCase();
  const bothFontsAllowlisted = V3_ALLOWLIST_FONTS.has(dispFam) && V3_ALLOWLIST_FONTS.has(bodyFam);
  const bothFontsLoaded = Boolean(qa.desktop.displayFontLoaded && qa.desktop.bodyFontLoaded);
  if (!bothFontsAllowlisted) penalties.push('non_allowlist_font');
  if (!bothFontsLoaded) penalties.push('unloaded_font');

  const scales = (typo?.scalePx ?? []).map(Number).filter((x) => Number.isFinite(x) && x > 0);
  const scaleRatio = scales.length >= 2 ? Math.max(...scales) / Math.min(...scales) : Number(typo?.scaleRatio ?? 1);
  let scaleScore = 1.0;
  if (scaleRatio < 4.0) {
    scaleScore = clamp01((scaleRatio - 1.5) / 2.5);
    penalties.push(`flat_scale_ratio(${scaleRatio.toFixed(1)}x)`);
  } else if (scaleRatio > 8.2) {
    // Actively penalize Goodhart runaway display scale (e.g. 11.2x -> 0.40)
    scaleScore = clamp01(1.0 - (scaleRatio - 8.2) * 0.2);
    penalties.push(`overshoot_scale_ratio(${scaleRatio.toFixed(1)}x)`);
  }
  const stepDiscipline = scales.length >= 4 && scales.length <= 6 ? 1.0 : 0.65;
  const fontAuthenticity = bothFontsAllowlisted && bothFontsLoaded ? 1.0 : 0.0;
  const typeDisciplineScore = clamp01(fontAuthenticity * (0.65 * scaleScore + 0.35 * stepDiscipline));

  // 3) Capped structural + multi-stop full-page visual craft (blocks overshooting craft-v1 past 0.72!)
  const cappedV1 = clamp01(Math.min(Math.max(0, craftV1Full), 0.72) / 0.72);
  const multiVisual = clamp01(craftV2SiglipFull);
  const craftScore = clamp01(0.42 * cappedV1 + 0.58 * multiVisual);

  // 4) Canonical brief/composition fidelity + batch diversity anti-collapse regularizer
  const heroStrat = String(bp.composition?.heroStrategy ?? '').trim();
  const heroStrategyCanonical = CANONICAL_HERO_STRATEGIES.has(heroStrat);
  if (!heroStrategyCanonical) penalties.push(`non_canonical_heroStrategy(${heroStrat})`);

  const heroH = Number(hero?.heightScreens ?? 1.0);
  const heroHeightOk = heroH >= 0.65 && heroH <= 0.98;
  if (!heroHeightOk) penalties.push(`hero_height_out_of_range(${heroH})`);

  const antiUniform = Boolean(bp.composition?.antiUniformGrid) && sections.every((s) => !s.equalRowGrid);
  if (!antiUniform) penalties.push('uniform_grid_detected');

  let diversityFactor = 1.0;
  if (batchContext) {
    // Penalize monoculture collapse when a single font/strategy/surface exceeds fair share
    const fPen = Math.max(0, (batchContext.displayFontFreq ?? 0) - 0.35) * 0.55;
    const hPen = Math.max(0, (batchContext.heroStrategyFreq ?? 0) - 0.55) * 0.45;
    const sPen = Math.max(0, (batchContext.surfaceModeFreq ?? 0) - 0.65) * 0.35;
    diversityFactor = clamp01(1.0 - fPen - hPen - sPen);
    if (diversityFactor < 0.85) penalties.push('batch_style_collapse_penalty');
  }

  const structFit = (heroStrategyCanonical ? 0.35 : 0.0) + (heroHeightOk ? 0.35 : 0.0) + (antiUniform ? 0.30 : 0.0);
  const briefDiversityScore = clamp01(0.55 * structFit + 0.45 * diversityFactor);

  // Combine with strict QA hard cap
  const rawTotal =
    0.28 * contentScore +
    0.22 * typeDisciplineScore +
    0.32 * craftScore +
    0.18 * briefDiversityScore;

  const passedCount = qa.checks.filter((c) => c.passed).length;
  const qaRatio = qa.checks.length > 0 ? passedCount / qa.checks.length : 0;
  const cappedByQa = !qa.passed;
  const total = cappedByQa ? Math.min(rawTotal, 0.25 * qaRatio) : rawTotal;
  if (cappedByQa) penalties.push(`qa_hard_cap(${qa.failedChecks.join(',')})`);

  return {
    total: round4(total),
    qaHardPassed: qa.passed,
    cappedByQa,
    components: {
      contentScore: round4(contentScore),
      typeDisciplineScore: round4(typeDisciplineScore),
      craftScore: round4(craftScore),
      briefDiversityScore: round4(briefDiversityScore),
    },
    diagnostics: {
      hasShowcaseSection,
      showcaseItemsCount: validItemsCount,
      populatedSubcopyRatio: round4(populatedSubcopyRatio),
      scaleRatio: round4(scaleRatio),
      bothFontsAllowlisted,
      bothFontsLoaded,
      heroStrategyCanonical,
      penalties,
    },
  };
}
