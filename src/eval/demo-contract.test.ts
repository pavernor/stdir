import assert from 'node:assert/strict';
import { classifyTimeMotion } from './demo-contract.js';
import type { ProbeOutput } from '../probe/types.js';

console.log('[test] Starting demo-contract.test.ts...');

function makeTrace(options: { observations?: unknown; sampling?: ProbeOutput['metadata']['timeSampling'] }): ProbeOutput {
  return {
    metadata: {
      url: 'https://example.com',
      slug: 'test',
      title: 'test',
      viewport: [1440, 900],
      totalScrollHeight: 2000,
      scrollSteps: [0, 1000],
      denseScanCount: 2,
      keyframeCoverage: 1,
      sampledAt: '2026-01-01T00:00:00Z',
      elementCount: 1,
      rawDomNodeCount: 1,
      domTokensEstimate: 0,
      estimatedTokens: 0,
      renderingParadigm: 'dom',
      dominantFontFamily: 'Graphik',
      consentDismissed: null,
      userAgent: 'test',
      ...(options.sampling ? { timeSampling: options.sampling } : {}),
    },
    legend: '',
    screenshots: [],
    elements: [],
    ...(options.observations ? { timeObservations: options.observations as never } : {}),
  } as ProbeOutput;
}

// Kanal waktu diukur (timeObservations ada) dan hasilnya nihil → not-applicable
// dengan bukti run. Paritas dengan interactionDiscovery: nihil terukur bukan
// ketiadaan bukti. (overreacted dulu incomplete hanya karena ini.)
{
  const check = classifyTimeMotion(
    makeTrace({
      observations: [],
      sampling: { windowMs: 12000, samples: 1320344, runs: 3, completedLoadRuns: 2, positions: [0, 0.25, 0.5, 0.75, 1], interactions: [] },
    }),
  );
  assert.equal(check.status, 'not-applicable', 'nihil terukur → not-applicable');
  assert.ok(check.detail.includes('2 completed load run'), `bukti run dalam detail: ${check.detail}`);
  assert.ok(check.detail.includes('12000ms'), `jendela waktu dalam detail: ${check.detail}`);
  console.log('  ✓ measured-nil time channel → not-applicable with run evidence');
}

// Trace lama TANPA timeObservations → tetap unverified (ketiadaan pengukuran
// tidak boleh diklaim sebagai bukti negatif).
{
  const check = classifyTimeMotion(makeTrace({}));
  assert.equal(check.status, 'unverified', 'tanpa timeObservations → unverified');
  console.log('  ✓ missing time observations stays unverified (no negative-evidence claim)');
}

// Sampling ada tetapi earlyExit tidak (varian lama) → fallback completedLoadRuns/runs.
{
  const check = classifyTimeMotion(
    makeTrace({
      observations: [],
      sampling: { windowMs: 8000, samples: 100, positions: [0], interactions: [], runs: 2, completedLoadRuns: 2 },
    }),
  );
  assert.equal(check.status, 'not-applicable');
  assert.ok(check.detail.includes('2 completed load run'));
  console.log('  ✓ fallback run evidence (completedLoadRuns/runs) works');
}

console.log('[test] All demo-contract tests passed successfully!\n');
