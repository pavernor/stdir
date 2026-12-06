/**
 * Unit tests for Craft Verifier (v1) — white-box feature extraction,
 * anti-gaming guards, OOD confidence checks, PageNodeMetric fallback,
 * and LLM diagnostic feedback adapter.
 *
 * Run: tsx src/eval/craft-verifier.test.ts
 */
import assert from 'node:assert/strict';
import type { CompactElement, ProbeOutput } from '../probe/types.js';
import type { PageNodeMetric } from './metrics.js';
import {
  craftToFeedbackViolations,
  extractCraftFeaturesFromTrace,
  formatCraftReport,
  loadCraftModel,
  perceptualLuminance,
  scoreCraftFromNodes,
  scoreCraftFromTrace,
} from './craft-verifier.js';

console.log('[test] Starting craft-verifier.test.ts...');

function makeTrace(
  elements: Partial<CompactElement>[],
  metaOver: Partial<ProbeOutput['metadata']> = {},
): Pick<ProbeOutput, 'metadata' | 'elements'> {
  return {
    metadata: {
      url: 'https://example.test/',
      slug: 'example-test',
      title: 'Example',
      viewport: [1440, 900],
      totalScrollHeight: 4500,
      dominantFontFamily: 'Neue Montreal',
      renderingParadigm: 'dom',
      capturedAssets: { fonts: 4, models: 0, media: 10 },
      ...metaOver,
    } as ProbeOutput['metadata'],
    elements: elements.map((el, i) => ({
      id: el.id ?? `elem_${i}`,
      tag: el.tag ?? 'div',
      role: el.role ?? 'container',
      text: el.text ?? '',
      rect: el.rect ?? [0, 0, 100, 40],
      style: el.style ?? { fs: 16, fw: 400 },
      states: el.states ?? [],
    })) as unknown as CompactElement[],
  };
}

// ── 1. Model artifact integrity ────────────────────────────────────────────
{
  const model = loadCraftModel();
  assert.equal(model.schemaVersion, 'craft-verifier/1.0');
  for (const name of ['full', 'static', 'geometry_minimal'] as const) {
    const prof = model.profiles[name];
    assert.ok(prof, `missing profile ${name}`);
    const n = prof.features.length;
    assert.ok(n > 0);
    assert.equal(prof.impute_median.length, n);
    assert.equal(prof.scaler_mean.length, n);
    assert.equal(prof.scaler_scale.length, n);
    assert.equal(prof.weights.length, n);
    assert.ok(Number.isFinite(prof.intercept));
  }
  console.log('  ✓ model artifact loads cleanly with all 3 profiles intact');
}

// ── 2. Bugfix guard: full-width centered hero has TRUE asymmetry = 0 ───────
{
  const trace = makeTrace([
    { tag: 'img', role: 'media', rect: [0, 0, 1440, 900] },
    { tag: 'h1', role: 'heading', text: 'MONUMENTAL', rect: [220, 200, 1000, 140], style: { fs: 120, fw: 600, ls: -2.4 } },
    { tag: 'p', role: 'typography', text: 'Body copy here', rect: [220, 380, 1000, 40], style: { fs: 16, fw: 400 } },
  ]);
  const ex = extractCraftFeaturesFromTrace(trace);
  assert.ok(Math.abs((ex.features.asymmetry_true ?? 1)) < 1e-9, `expected 0 true asymmetry, got ${ex.features.asymmetry_true}`);
  assert.ok((ex.features.centered_mass ?? 0) > 0.99, `expected centered_mass ~1, got ${ex.features.centered_mass}`);
  console.log('  ✓ symmetric full-width hero gives true asymmetry=0 (fixes >= bug)');
}

// ── 3. Bugfix guard: <iframe> preview is NOT counted as curated hero media ─
{
  const traceIframe = makeTrace([
    { tag: 'iframe', role: 'media', rect: [60, 100, 1320, 780] },
    { tag: 'h1', role: 'heading', text: 'Blocks', rect: [60, 20, 400, 48], style: { fs: 36, fw: 600 } },
    { tag: 'p', role: 'typography', text: 'Docs', rect: [60, 72, 400, 24], style: { fs: 14, fw: 400 } },
  ]);
  const ex = extractCraftFeaturesFromTrace(traceIframe);
  // log(0 + 1e-3) ≈ -6.9078
  assert.ok((ex.features.log_fold_media ?? 0) < -6.5, `iframe must not count as hero media: ${ex.features.log_fold_media}`);
  console.log('  ✓ iframe preview frame excluded from hero media coverage');
}

// ── 4. Anti-gaming guard: hidden 1px span cannot spoof type_range ──────────
{
  const normalEls: Partial<CompactElement>[] = [];
  for (let i = 0; i < 40; i += 1) {
    normalEls.push({ tag: 'p', role: 'typography', text: `line ${i}`, rect: [80, 100 + i * 30, 500, 22], style: { fs: 16, fw: 400 } });
  }
  normalEls.push({ tag: 'h1', role: 'heading', text: 'Title', rect: [80, 20, 600, 60], style: { fs: 48, fw: 600 } });
  const cleanEx = extractCraftFeaturesFromTrace(makeTrace(normalEls));

  // Inject a 1px adversarial text element trying to game max/min ratio to 48x!
  const gamedEls = [...normalEls, { tag: 'span', role: 'typography' as const, text: '.', rect: [0, 0, 2, 2] as [number, number, number, number], style: { fs: 1, fw: 400 } }];
  const gamedEx = extractCraftFeaturesFromTrace(makeTrace(gamedEls));
  assert.ok(
    Math.abs((gamedEx.features.type_range ?? 0) - (cleanEx.features.type_range ?? 0)) < 0.05,
    `1px span spoofed type_range: clean=${cleanEx.features.type_range} vs gamed=${gamedEx.features.type_range}`,
  );
  console.log('  ✓ anti-gaming p05+8px floor blocks 1px font-size spoofing');
}

// ── 5. Curated editorial page outscores generic 3-column house UI ──────────
{
  const curatedEls: Partial<CompactElement>[] = [
    { tag: 'video', role: 'media', rect: [0, 0, 1440, 900], states: [{ s: 0, y: 0, v: 1 }, { s: 0.5, y: 0, v: 1, t: 'matrix(1,0,0,1,0,-80)' }] },
    { tag: 'h1', role: 'heading', text: 'STUDIO', rect: [120, 240, 1200, 180], style: { fs: 136, fw: 500, ls: -3.2 }, states: [{ s: 0, y: 240, v: 1, o: 1 }, { s: 0.3, y: 100, v: 1, o: 0.2 }] },
    { tag: 'h2', role: 'heading', text: 'Selected Works', rect: [120, 1100, 700, 80], style: { fs: 64, fw: 500, ls: -1.4 } },
    { tag: 'img', role: 'media', rect: [120, 1250, 760, 520] },
    { tag: 'img', role: 'media', rect: [940, 1420, 380, 300] },
  ];
  for (let i = 0; i < 110; i += 1) {
    curatedEls.push({
      tag: 'p',
      role: 'typography',
      text: `editorial copy ${i}`,
      rect: [120 + (i % 2) * 520, 1900 + Math.floor(i / 2) * 140, 440, 28],
      style: { fs: i % 5 === 0 ? 24 : 15, fw: 400, ls: -0.3 },
      states: i % 4 === 0 ? [{ s: 0, y: 1900, v: 1, o: 0 }, { s: 0.6, y: 200, v: 1, o: 1 }] : [],
    });
  }
  const curatedRes = scoreCraftFromTrace(
    makeTrace(curatedEls, {
      slug: 'curated-studio',
      totalScrollHeight: 11000,
      dominantFontFamily: 'Founders Grotesk',
      capturedAssets: { fonts: 6, models: 0, media: 20 },
    }),
  );

  const genericEls: Partial<CompactElement>[] = [
    { tag: 'h1', role: 'heading', text: 'Build Better Faster', rect: [420, 90, 600, 48], style: { fs: 36, fw: 700 } },
    { tag: 'p', role: 'typography', text: 'Subtitle text', rect: [440, 150, 560, 24], style: { fs: 16, fw: 400 } },
  ];
  // 4 rows of 3 uniform cards + many messy font sizes + generic system font
  const messySizes = [11, 12, 13, 14, 15, 16, 18, 20, 22, 24, 28, 32];
  for (let row = 0; row < 12; row += 1) {
    const y = 260 + row * 220;
    for (let col = 0; col < 3; col += 1) {
      genericEls.push({ tag: 'div', role: 'card', rect: [120 + col * 410, y, 380, 190], style: { fs: 14, fw: 400 } });
      genericEls.push({
        tag: 'p',
        role: 'typography',
        text: `Card ${row}-${col}`,
        rect: [140 + col * 410, y + 30, 340, 24],
        style: { fs: messySizes[(row * 3 + col) % messySizes.length], fw: [300, 400, 500, 600, 700, 800][(row + col) % 6] },
      });
      genericEls.push({ tag: 'button', role: 'button', text: 'Learn more', rect: [140 + col * 410, y + 120, 120, 36], style: { fs: 13, fw: 600 } });
    }
  }
  const genericRes = scoreCraftFromTrace(
    makeTrace(genericEls, {
      slug: 'generic-saas',
      totalScrollHeight: 2800,
      dominantFontFamily: 'Roboto, sans-serif',
      capturedAssets: { fonts: 0, models: 0, media: 0 },
    }),
  );

  assert.ok(curatedRes.score > 0.75, `expected curated score > 0.75, got ${curatedRes.score}`);
  assert.equal(curatedRes.band, 'curated');
  assert.ok(genericRes.score < 0.25, `expected generic score < 0.25, got ${genericRes.score}`);
  assert.equal(genericRes.band, 'generic');
  assert.equal(craftToFeedbackViolations(curatedRes).length, 0);
  const violations = craftToFeedbackViolations(genericRes);
  assert.ok(violations.length >= 2, `expected actionable feedback violations, got ${violations.length}`);
  assert.ok(formatCraftReport(genericRes).includes('generic-saas'));
  console.log(`  ✓ curated (${curatedRes.score.toFixed(3)}) cleanly beats generic 3-col (${genericRes.score.toFixed(3)}) + feedback works`);
}

// ── 6. OOD / low-confidence guard & PageNodeMetric fallback ────────────────
{
  const tiny = scoreCraftFromTrace(
    makeTrace(
      [{ tag: 'h1', role: 'heading', text: 'Hi', rect: [100, 100, 300, 50], style: { fs: 40 } }],
      { viewport: [390, 844] },
    ),
  );
  assert.equal(tiny.confidence, 'low');
  assert.ok(tiny.confidenceReasons.length >= 2);

  const nodes: PageNodeMetric[] = [];
  for (let i = 0; i < 60; i += 1) {
    nodes.push({ id: `n${i}`, x: 100, y: 100 + i * 40, width: 600, height: 24, fontSize: i === 0 ? 96 : 16, hasText: true });
  }
  const nodeRes = scoreCraftFromNodes(nodes, { width: 1440, height: 900 });
  assert.equal(nodeRes.profile, 'geometry_minimal');
  assert.ok(nodeRes.score >= 0 && nodeRes.score <= 1);
  assert.ok(perceptualLuminance('#ffffff') === 1.0 && perceptualLuminance('#000000') === 0.0);
  console.log('  ✓ OOD confidence guards and PageNodeMetric fallback verified');
}

console.log('[test] All craft-verifier unit tests passed.');
