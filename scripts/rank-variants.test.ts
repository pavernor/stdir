import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DesignBlueprint } from '../src/compiler/blueprint-compiler.js';
import { loadDefaultPrior, renderVariantsGalleryHtml } from './rank-variants.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeDevCandidate(opts: {
  displayFamily: string;
  bodyFamily?: string;
  surfaceMode: 'dark' | 'light';
  ground: string;
  surface: string;
  ink: string;
  muted: string;
  accent: string;
  heroStrategy: 'asymmetric_split' | 'monumental_type_stage' | 'full_bleed_overlay';
  ctaLabel?: string;
  artDirection?: string;
}): DesignBlueprint {
  return {
    version: 'design-intent/1.0',
    brandName: 'VoltDB',
    archetype: 'minimalist_saas',
    artDirection: opts.artDirection ?? `Developer Postgres platform using ${opts.displayFamily} display typography.`,
    theme: {
      surfaceMode: opts.surfaceMode,
      colors: {
        ground: opts.ground,
        surface: opts.surface,
        ink: opts.ink,
        muted: opts.muted,
        accent: opts.accent,
      },
      typography: {
        displayFamily: opts.displayFamily,
        bodyFamily: opts.bodyFamily ?? 'Work Sans',
        scalePx: [13, 16, 28, 48, 84],
        scaleRatio: 6.46,
        displayWeight: 600,
        bodyWeight: 400,
        displayTrackingEm: -0.02,
      },
    },
    composition: {
      scrollDepthScreens: 4.5,
      heroStrategy: opts.heroStrategy,
      aboveFoldMediaRatio: 0.65,
      antiUniformGrid: true,
      sectionGapPx: 96,
      sections: [
        {
          id: 'sec_0',
          role: 'hero',
          layout: opts.heroStrategy,
          heightScreens: 0.85,
          surface: 'ground',
          headlinePx: 84,
          headline: 'Edge Postgres Without Cold Starts',
          subcopy: 'Instant branching, global read replicas, and predictable pricing for VoltDB teams.',
          ctaLabel: opts.ctaLabel ?? 'Start Free',
          hasMedia: true,
          mediaStyle: 'asymmetric_frame',
          cardCount: 0,
          equalRowGrid: false,
          motion: 'opacity_reveal',
        },
        {
          id: 'sec_1',
          role: 'showcase',
          layout: 'staggered_bento',
          heightScreens: 1.0,
          surface: 'surface',
          headlinePx: 48,
          headline: 'Core Capabilities',
          subcopy: 'Built for low-latency Postgres workloads at global edge scale.',
          items: [
            { title: 'Instant Branching', meta: '< 200ms', description: 'Fork production schemas in milliseconds for every pull request.' },
            { title: 'Edge Replicas', meta: '35 Regions', description: 'Serve read queries from the region closest to your users.' },
            { title: 'Connection Pooling', meta: 'Built-in', description: 'Handle 100k serverless connections with zero cold overhead.' },
          ],
          hasMedia: true,
          mediaStyle: 'asymmetric_frame',
          cardCount: 3,
          equalRowGrid: false,
          motion: 'opacity_reveal',
        },
        {
          id: 'sec_2',
          role: 'pricing',
          layout: 'pricing',
          heightScreens: 0.9,
          surface: 'ground',
          headlinePx: 44,
          headline: 'Pricing',
          subcopy: 'Start free and scale storage and compute independently.',
          items: [
            { title: 'Starter', meta: '$0/mo', description: '10 GB storage, instant branches, and community support.' },
            { title: 'Pro (Popular)', meta: '$49/mo', description: 'Autoscaling compute, point-in-time recovery, and read replicas.' },
            { title: 'Enterprise', meta: '$299/mo', description: 'Dedicated clusters, SOC2 compliance, and 24/7 SLA.' },
          ],
          hasMedia: false,
          mediaStyle: 'none',
          cardCount: 3,
          equalRowGrid: false,
          motion: 'static',
        },
        {
          id: 'sec_3',
          role: 'faq',
          layout: 'faq',
          heightScreens: 0.75,
          surface: 'surface',
          headlinePx: 40,
          headline: 'Frequently Asked Questions',
          subcopy: 'Answers for engineering teams migrating from legacy Postgres.',
          items: [
            { title: 'Is VoltDB wire-compatible with Postgres?', description: 'Yes, connect with psql, Prisma, Drizzle, or any Postgres driver.' },
            { title: 'How fast are database branches?', description: 'Copy-on-write storage provisions isolated branches in under 200ms.' },
          ],
          hasMedia: false,
          mediaStyle: 'none',
          cardCount: 2,
          equalRowGrid: false,
          motion: 'static',
        },
        {
          id: 'sec_4',
          role: 'footer',
          layout: 'editorial_stack',
          heightScreens: 0.5,
          surface: 'inverted',
          headlinePx: 28,
          headline: 'VoltDB',
          subcopy: 'Write to founders@voltdb.dev.',
          hasMedia: false,
          mediaStyle: 'none',
          cardCount: 0,
          equalRowGrid: false,
          motion: 'static',
        },
      ],
    },
    kinetics: { paradigm: 'dom', motionDensity: 'subtle', hasMidpagePin: false, parallaxLayers: 1 },
  };
}

// 1) loadDefaultPrior degrades *safely*: a missing training JSONL falls back to the committed
//    frozen prior (never to trainCount = 0, which would zero every designFit z-score).
{
  const frozenPath = path.join(ROOT, 'models', 'brief-fit-prior-v31.json');
  const missing = loadDefaultPrior('/nonexistent/does-not-exist.jsonl');
  if (fs.existsSync(frozenPath)) {
    assert.equal(missing.source, 'frozen-json');
    assert.equal(missing.trainCount, 122, `expected the committed frozen prior (122 rows), got ${missing.trainCount}`);
  } else {
    assert.equal(missing.source, 'empty');
    assert.equal(missing.trainCount, 0);
  }
  const defaultTrainPath = path.join(ROOT, 'experiments', 'design-lora-03', 'data_v31', 'sft_train.jsonl');
  if (fs.existsSync(defaultTrainPath)) {
    const real = loadDefaultPrior();
    assert.equal(real.source, 'train-jsonl');
    assert.ok(real.trainCount >= 100, `expected >= 100 training rows in default prior, got ${real.trainCount}`);
  } else {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rank-variants-prior-'));
    try {
      const synthPath = path.join(tmp, 'sft_train.jsonl');
      const bp = makeDevCandidate({
        displayFamily: 'Space Grotesk',
        surfaceMode: 'dark',
        ground: '#0b0e14',
        surface: '#141923',
        ink: '#f3f4f6',
        muted: '#9ca3af',
        accent: '#22c55e',
        heroStrategy: 'asymmetric_split',
      });
      const row = JSON.stringify({
        task: 'brief_to_blueprint',
        domain: 'voltdb.dev',
        messages: [
          { role: 'system', content: 'Design-intent generator.' },
          { role: 'user', content: 'Brand / Page Title: VoltDB\nCategory: developer platform' },
          { role: 'assistant', content: JSON.stringify(bp) },
        ],
      });
      fs.writeFileSync(synthPath, `${row}\n${row}\n`, 'utf-8');
      const loaded = loadDefaultPrior(synthPath);
      assert.equal(loaded.trainCount, 2, `expected 2 synthetic training rows, got ${loaded.trainCount}`);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
}

// 2) End-to-end CLI ranking: honors explicit dark mode, penalizes Gloock override, skips duplicate twin, exports React + gallery.html
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rank-variants-test-'));
  try {
    const poolDir = path.join(tmp, 'pool');
    const outDir = path.join(tmp, 'out');
    fs.mkdirSync(poolDir, { recursive: true });

    const brief = [
      'Brand / Page Title: VoltDB',
      'Category: developer platform',
      'Content Outline (5 sections):',
      '  - hero: "VoltDB"',
      '  - showcase: "Core Capabilities"',
      '  - pricing: "Pricing"',
      '  - faq: "Frequently Asked Questions"',
      '  - footer: "Contact"',
      'Creative Direction Notes: Dark-mode developer platform for an edge Postgres database called VoltDB with pricing and FAQ',
    ].join('\n');
    const briefPath = path.join(tmp, 'brief.txt');
    fs.writeFileSync(briefPath, brief, 'utf-8');

    // k1: ideal dark dev candidate (Space Grotesk, emerald accent, 0 overrides)
    const k1 = makeDevCandidate({
      displayFamily: 'Space Grotesk',
      surfaceMode: 'dark',
      ground: '#0b0e14',
      surface: '#141923',
      ink: '#f3f4f6',
      muted: '#9ca3af',
      accent: '#22c55e',
      heroStrategy: 'asymmetric_split',
    });
    // k2: near-duplicate twin of k1 (same font/surface/hero/colors — should be skipped by selectDiverseTopK!)
    const k2 = makeDevCandidate({
      displayFamily: 'Space Grotesk',
      surfaceMode: 'dark',
      ground: '#0b0e14',
      surface: '#141923',
      ink: '#f3f4f6',
      muted: '#9ca3af',
      accent: '#22c55e',
      heroStrategy: 'asymmetric_split',
    });
    // k3: distinct dark dev candidate (Geist Mono, cyan accent, monumental_type_stage, 0 overrides)
    const k3 = makeDevCandidate({
      displayFamily: 'Geist Mono',
      surfaceMode: 'dark',
      ground: '#09090b',
      surface: '#18181b',
      ink: '#fafafa',
      muted: '#a1a1aa',
      accent: '#38bdf8',
      heroStrategy: 'monumental_type_stage',
    });
    // k4: distinct dark dev candidate (Syne, amber accent, full_bleed_overlay, 0 overrides)
    const k4 = makeDevCandidate({
      displayFamily: 'Syne',
      surfaceMode: 'dark',
      ground: '#0d1117',
      surface: '#161b22',
      ink: '#f0f6fc',
      muted: '#8b949e',
      accent: '#f59e0b',
      heroStrategy: 'full_bleed_overlay',
    });
    // k5: light mode + Gloock serif clash + generic "Explore Work" CTA (violates explicit dark mode + triggers overrides)
    const k5 = makeDevCandidate({
      displayFamily: 'Gloock',
      surfaceMode: 'light',
      ground: '#ffffff',
      surface: '#f3f4f6',
      ink: '#111111',
      muted: '#6b7280',
      accent: '#111111',
      heroStrategy: 'asymmetric_split',
      ctaLabel: 'Explore Work',
    });

    const map: Record<string, DesignBlueprint> = { k1, k2, k3, k4, k5 };
    for (const [id, bp] of Object.entries(map)) {
      fs.writeFileSync(path.join(poolDir, `${id}.json`), JSON.stringify(bp, null, 2), 'utf-8');
    }

    const res = spawnSync(
      'npx',
      [
        'tsx',
        path.join(ROOT, 'scripts', 'rank-variants.ts'),
        '--candidates-dir',
        poolDir,
        '--brief',
        briefPath,
        '--variants',
        '3',
        '--out',
        outDir,
        '--react',
        '--domain',
        'voltdb.dev',
        '--json',
      ],
      { cwd: ROOT, encoding: 'utf-8' },
    );
    assert.equal(res.status, 0, `rank-variants failed: ${res.stderr}`);
    const out = JSON.parse(res.stdout) as {
      poolSize: number;
      selectedCount: number;
      variants: Array<{ candidateId: string; surfaceMode: string; overrides: string[]; distanceFromTop1: number; grammar: string }>;
      rankedPool: Array<{ candidateId: string; poolRank: number }>;
    };

    assert.equal(out.poolSize, 5);
    assert.equal(out.selectedCount, 3);
    // k5 (wrong light mode + Gloock override) must rank DEAD LAST in the pool!
    assert.equal(out.rankedPool[out.rankedPool.length - 1]!.candidateId, 'k5', 'wrong surface + override candidate must rank last');
    // All 3 selected diverse variants must be dark mode and skip the duplicate twin!
    const selectedIds = out.variants.map((v) => v.candidateId);
    assert.ok(!(selectedIds.includes('k1') && selectedIds.includes('k2')), `duplicate twin should be skipped: ${selectedIds.join(',')}`);
    assert.ok(!selectedIds.includes('k5'), `low-fit light candidate should not be picked over 3 dark candidates: ${selectedIds.join(',')}`);
    assert.ok(out.variants.every((v) => v.surfaceMode === 'dark'));
    assert.ok(out.variants.every((v) => v.overrides.length === 0));
    assert.ok(out.variants[1]!.distanceFromTop1 >= 0.15, 'variant #2 must be genuinely distinct from #1');
    assert.ok(out.variants[2]!.distanceFromTop1 >= 0.15, 'variant #3 must be genuinely distinct from #1');

    // Verify all compiled files, React exports, manifest, and gallery.html exist
    assert.ok(fs.existsSync(path.join(outDir, 'gallery.html')));
    assert.ok(fs.existsSync(path.join(outDir, 'variants.json')));
    assert.ok(fs.existsSync(path.join(outDir, 'index.html')));
    assert.ok(fs.existsSync(path.join(outDir, 'react', 'package.json')));
    for (let i = 1; i <= 3; i++) {
      assert.ok(fs.existsSync(path.join(outDir, `variant-${i}`, 'index.html')));
      assert.ok(fs.existsSync(path.join(outDir, `variant-${i}`, 'blueprint.json')));
      assert.ok(fs.existsSync(path.join(outDir, `variant-${i}`, 'react', 'package.json')));
    }
    const gallery = fs.readFileSync(path.join(outDir, 'gallery.html'), 'utf-8');
    assert.match(gallery, /Selected Design Variants \(3 of 5\)/);
    assert.match(gallery, /variant-1\/index\.html/);
    assert.match(gallery, /variant-3\/index\.html/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// 3) Gallery renderer escapes HTML safely
{
  const html = renderVariantsGalleryHtml({
    briefSummary: '<script>alert(1)</script>',
    poolSize: 1,
    variants: [],
  });
  assert.ok(!html.includes('<script>alert(1)</script>'));
  assert.ok(html.includes('&lt;script&gt;'));
}

// 4) --render QA failure transparency + --strict-qa exits non-zero when 0 candidates pass QA
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rank-strict-qa-'));
  try {
    const bpPath = path.join(tmp, 'badfont.json');
    const badFontBp = makeDevCandidate({
      displayFamily: 'TotallyNonexistentFontXYZ',
      bodyFamily: 'Work Sans',
      surfaceMode: 'dark',
      ground: '#0b0e14',
      surface: '#141923',
      ink: '#f3f4f6',
      muted: '#9ca3af',
      accent: '#22c55e',
      heroStrategy: 'asymmetric_split',
    });
    fs.writeFileSync(bpPath, JSON.stringify(badFontBp, null, 2), 'utf-8');

    // Without --strict-qa: exports fallback with explicit qaFailedChecks + warning on stderr
    const outDir = path.join(tmp, 'out');
    const warnRes = spawnSync(
      'npx',
      ['tsx', path.join(ROOT, 'scripts', 'rank-variants.ts'), bpPath, '--brief-text', 'VoltDB', '--variants', '1', '--out', outDir, '--render', '--json'],
      { cwd: ROOT, encoding: 'utf-8' },
    );
    assert.equal(warnRes.status, 0, `expected soft fallback without --strict-qa: ${warnRes.stderr}`);
    assert.match(warnRes.stderr, /WARNING: 0\/1 candidates passed all QA gates/);
    const manifest = JSON.parse(warnRes.stdout) as { qaPassedCount: number; variants: Array<{ qaPassed: boolean; qaFailedChecks: string[] }> };
    assert.equal(manifest.qaPassedCount, 0);
    assert.equal(manifest.variants[0]!.qaPassed, false);
    assert.ok(manifest.variants[0]!.qaFailedChecks.includes('real_fonts_loaded'));

    // With --strict-qa: exits non-zero cleanly
    const strictRes = spawnSync(
      'npx',
      ['tsx', path.join(ROOT, 'scripts', 'rank-variants.ts'), bpPath, '--brief-text', 'VoltDB', '--variants', '1', '--render', '--strict-qa'],
      { cwd: ROOT, encoding: 'utf-8' },
    );
    assert.notEqual(strictRes.status, 0, '--strict-qa must exit non-zero when 0 candidates pass QA');
    assert.match(strictRes.stderr, /ERROR \(--strict-qa\): 0\/1 candidates passed/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

console.log('rank-variants.test.ts: ALL 4 SUITES PASSED');
