#!/usr/bin/env tsx
/**
 * Build the three arms of the blinded human study designed in review round 2, so that one A/B/C
 * session simultaneously answers both open questions:
 *
 *   A  v3.1 greedy + legacy Swiss compiler      (the pre-grammar monoculture baseline that craft-v1 likes)
 *   B  v3.1 + Brief-Fit (K=4, T=0.7) + grammar  (the full fine-tuned neurosymbolic system)
 *   C  glm-4.5-flash + Brief-Fit (K=4) + grammar (zero-training control through the same compiler)
 *
 * Why A and B differ only by compiler+ranker and B and C differ only by proposer: a single study then
 * separates "does compilation/ranking beat Swiss monoculture?" from "does fine-tuning beat a hosted
 * proposer behind the same compiler?" — the two claims the paper leans on and has never had a human
 * signal for.
 *
 * Output: experiments/design-lora-03/rendered/blind_final_v31/{A,B,C}/<domain>/index.html (+ assets)
 *         plus a manifest the blind-eval server can read.
 *
 * Rendering is CPU-only Playwright; every blueprint already exists on disk.
 *
 * Usage:
 *   npx tsx experiments/design-lora-03/build_blind_study_arms.ts            # render all three arms
 *   npx tsx experiments/design-lora-03/build_blind_study_arms.ts --arm B    # one arm only
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { extractJsonObject, inspectCompile, validateBlueprint, type DesignBlueprint } from '../../src/compiler/blueprint-compiler.js';
import { probeCompiledHtmlPage } from '../../src/compiler/blueprint-probe.js';
import { runBlueprintQa } from '../../src/compiler/blueprint-qa.js';
import {
  combineWithinPool,
  briefFitComponentValue,
  DEFAULT_BRIEF_FIT_WEIGHTS,
  deserializeBriefDesignPrior,
  evaluateBriefFit,
  type SerializedBriefDesignPrior,
} from '../../src/eval/brief-fit.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const EXP = path.join(ROOT, 'experiments', 'design-lora-03');
const R31 = path.join(EXP, 'results_v31');
const OUT = path.join(EXP, 'rendered', 'blind_final_v31');
const FROZEN_PRIOR = path.join(ROOT, 'models', 'brief-fit-prior-v31.json');

const ARMS = ['A', 'B', 'C'] as const;
type ArmId = (typeof ARMS)[number];

const ARM_SPEC: Record<ArmId, { label: string; proposer: string; grammar: boolean; rank: boolean }> = {
  A: { label: 'v3.1 greedy + legacy Swiss', proposer: 'v31', grammar: false, rank: false },
  B: { label: 'v3.1 + Brief-Fit + grammar', proposer: 'v31', grammar: true, rank: true },
  C: { label: 'glm-4.5-flash + Brief-Fit + grammar', proposer: 'glm', grammar: true, rank: true },
};

function readJsonl<T>(file: string): T[] {
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, 'utf-8')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => JSON.parse(l) as T);
}

function parseBp(raw: string): DesignBlueprint | null {
  if (!raw) return null;
  try {
    const v = validateBlueprint(extractJsonObject(raw));
    return v.ok && v.blueprint ? v.blueprint : null;
  } catch {
    return null;
  }
}

function loadPrior() {
  if (!fs.existsSync(FROZEN_PRIOR)) throw new Error(`missing ${path.relative(ROOT, FROZEN_PRIOR)}; run export_brief_fit_prior.ts`);
  return deserializeBriefDesignPrior(JSON.parse(fs.readFileSync(FROZEN_PRIOR, 'utf-8')) as SerializedBriefDesignPrior);
}

/** v3.1 greedy + K=4/T=0.7 samples (the candidates Table 6 ranks). */
function v31Candidates(): Map<string, { greedy: DesignBlueprint | null; samples: DesignBlueprint[] }> {
  const out = new Map<string, { greedy: DesignBlueprint | null; samples: DesignBlueprint[] }>();
  for (const row of readJsonl<{ domain: string; raw_output: string }>(path.join(R31, 'eval_v3_dpo_offline_7b.jsonl'))) {
    const bp = parseBp(row.raw_output);
    const cur = out.get(row.domain) ?? { greedy: null, samples: [] };
    cur.greedy = bp;
    out.set(row.domain, cur);
  }
  for (const row of readJsonl<{ domain: string; raw_output: string; error?: string }>(path.join(R31, 'probe_t07_v31_dpo.jsonl'))) {
    if (row.error) continue;
    const bp = parseBp(row.raw_output);
    if (!bp) continue;
    const cur = out.get(row.domain) ?? { greedy: null, samples: [] };
    cur.samples.push(bp);
    out.set(row.domain, cur);
  }
  return out;
}

/** glm-4.5-flash greedy + K=4/T=0.7 samples (the zero-training arm). */
function glmCandidates(): Map<string, { greedy: DesignBlueprint | null; samples: DesignBlueprint[] }> {
  const dir = path.join(R31, 'zeroshot_glm45flash');
  const out = new Map<string, { greedy: DesignBlueprint | null; samples: DesignBlueprint[] }>();
  for (const row of readJsonl<{ domain: string; raw_output: string }>(path.join(dir, 'greedy.jsonl'))) {
    out.set(row.domain, { greedy: parseBp(row.raw_output), samples: [] });
  }
  for (const row of readJsonl<{ domain: string; raw_output: string; error?: string }>(path.join(dir, 'samples.jsonl'))) {
    if (row.error || !row.raw_output) continue;
    const bp = parseBp(row.raw_output);
    if (!bp) continue;
    const cur = out.get(row.domain) ?? { greedy: null, samples: [] };
    cur.samples.push(bp);
    out.set(row.domain, cur);
  }
  return out;
}

/** Same selection the CLI does: Brief-Fit Best-of-N over the sampled pool, QA-deficient last. */
function briefFitPick(brief: string, samples: DesignBlueprint[], prior: ReturnType<typeof loadPrior>, domain: string): DesignBlueprint | null {
  if (samples.length === 0) return null;
  const scored = samples.map((bp) => {
    const bf = evaluateBriefFit({ brief, blueprint: bp, prior, domain });
    return {
      bp,
      comp: {
        grammar: briefFitComponentValue(bf, 'grammar'),
        designFit: briefFitComponentValue(bf, 'designFit'),
        content: briefFitComponentValue(bf, 'content'),
        consistency: briefFitComponentValue(bf, 'consistency'),
        explicit: briefFitComponentValue(bf, 'explicit'),
      },
    };
  });
  const scores = combineWithinPool(scored.map((s) => s.comp), DEFAULT_BRIEF_FIT_WEIGHTS);
  let best = 0;
  for (let i = 1; i < scores.length; i++) if (scores[i]! > scores[best]!) best = i;
  return scored[best]!.bp;
}

async function main(): Promise<void> {
  const only = process.argv.includes('--arm') ? process.argv[process.argv.indexOf('--arm') + 1] : null;
  const briefs = new Map(
    readJsonl<{ domain: string; brief: string }>(path.join(EXP, 'heldout_briefs_v31.jsonl')).map((r) => [r.domain, r.brief]),
  );
  if (briefs.size === 0) throw new Error('heldout_briefs_v31.jsonl missing; run export_heldout_briefs.ts');
  const prior = loadPrior();
  const v31 = v31Candidates();
  const glm = glmCandidates();
  const domains = [...briefs.keys()].sort();

  for (const arm of ARMS) {
    if (only && only !== arm) continue;
    const spec = ARM_SPEC[arm];
    const armDir = path.join(OUT, arm, spec.label.replace(/[^a-z0-9]+/gi, '_'));
    fs.mkdirSync(armDir, { recursive: true });
    const pool = spec.proposer === 'v31' ? v31 : glm;
    const picked: Array<{ domain: string; blueprint: DesignBlueprint; source: string }> = [];

    for (const domain of domains) {
      const cand = pool.get(domain);
      if (!cand) continue;
      let bp: DesignBlueprint | null = cand.greedy;
      let source = 'greedy';
      if (spec.rank) {
        const bf = briefFitPick(briefs.get(domain)!, cand.samples, prior, domain);
        if (bf) {
          bp = bf;
          source = 'brief-fit';
        }
      }
      if (!bp) continue;
      const pageDir = path.join(armDir, domain);
      fs.mkdirSync(pageDir, { recursive: true });
      const compiled = inspectCompile(bp, { grammar: spec.grammar ? 'auto' : 'legacy', domain });
      fs.writeFileSync(path.join(pageDir, 'index.html'), compiled.html, 'utf-8');
      fs.writeFileSync(path.join(pageDir, 'blueprint.json'), JSON.stringify(bp, null, 2), 'utf-8');
      fs.writeFileSync(
        path.join(pageDir, 'compile-meta.json'),
        JSON.stringify(
          {
            arm,
            armLabel: spec.label,
            domain,
            selectedBy: source,
            renderer: compiled.renderer,
            grammar: compiled.renderer === 'grammar' ? compiled.design.grammar : 'legacy',
            displayFamily: compiled.design.displayFamily,
          },
          null,
          2,
        ),
        'utf-8',
      );
      picked.push({ domain, blueprint: bp, source });
    }

    // Render the scroll stops the blind UI shows, and run the deterministic QA harness so this study
    // also produces the 10-Gate verdicts the zero-shot arm never had (qa/desktop-full.png,
    // qa/mobile-full.png are what blind-eval-server serves).
    const browser = await chromium.launch();
    const qaRows: Array<{ domain: string; passed: boolean; failed: string[] }> = [];
    try {
      for (const { domain } of picked) {
        const pageDir = path.join(armDir, domain);
        const p = await browser.newPage();
        try {
          await probeCompiledHtmlPage(p, path.join(pageDir, 'index.html'), pageDir, { url: `https://${domain}`, slug: domain });
        } finally {
          await p.close();
        }
        const qa = await runBlueprintQa(browser, path.join(pageDir, 'index.html'), pageDir);
        qaRows.push({ domain, passed: qa.passed, failed: qa.checks.filter((c) => !c.passed).map((c) => c.id) });
      }
    } finally {
      await browser.close();
    }
    fs.writeFileSync(path.join(armDir, 'qa-summary.json'), JSON.stringify(qaRows, null, 2), 'utf-8');
    const passCount = qaRows.filter((r) => r.passed).length;
    console.log(`[blind] arm ${arm} QA: ${passCount}/${qaRows.length} pages pass all gates`);

    fs.writeFileSync(
      path.join(armDir, 'arm-manifest.json'),
      JSON.stringify({ arm, label: spec.label, proposer: spec.proposer, grammar: spec.grammar, rank: spec.rank, domains: picked.map((p) => p.domain), selectedBy: picked.map((p) => ({ domain: p.domain, by: p.source })) }, null, 2),
      'utf-8',
    );
    console.log(`[blind] arm ${arm} (${spec.label}): ${picked.length} pages -> ${path.relative(ROOT, armDir)}`);
  }

  fs.writeFileSync(
    path.join(OUT, 'study-manifest.json'),
    JSON.stringify(
      {
        createdAt: new Date().toISOString(),
        arms: ARMS.map((a) => ({ arm: a, ...ARM_SPEC[a] })),
        domains,
        note: 'Run with --render to add Playwright screenshots; index.html is enough for a browser-only session.',
      },
      null,
      2,
    ),
    'utf-8',
  );
  console.log(`[blind] manifest -> ${path.relative(ROOT, path.join(OUT, 'study-manifest.json'))}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
