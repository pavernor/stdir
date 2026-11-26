/**
 * Visual gate must be DISCRIMINATIVE: it has to fail a wrong page, and it must
 * not report "pass" for a stop whose reference frame carries no evidence.
 *
 * History (2026-11-11, madebyigor): reference stops 0.25/0.50/0.75 were blank
 * (wrong scroll driver). The generated page reproduced the blank frames and
 * scored 0.99 → "visual PASS". An absolute threshold (0.55) cannot catch this:
 * frames share a full-viewport background, so even an EMPTY candidate scores
 * 0.7–0.96. The gate is now relative to measured null frames.
 *
 * Jalankan: tsx src/eval/visual-diff.test.ts
 */
import assert from 'node:assert/strict';
import fs from 'fs-extra';
import os from 'node:os';
import path from 'node:path';
import { chromium, type Browser } from 'playwright';
import {
  MIN_ABSOLUTE_SCORE,
  MIN_LIFT,
  VACUOUS_BASELINE,
  classifyVisualStep,
  evaluateVisualDiff,
  summarizeSettledFrames,
} from './visual-diff.js';
import type { ProbeOutput } from '../probe/types.js';

console.log('[test] Starting visual-diff.test.ts...');

// ── 1. Pure gate ───────────────────────────────────────────────────────────
{
  assert.deepEqual(classifyVisualStep({ score: 0.99, polarityInverted: false, baseline: 0.9937 }), { verdict: 'vacuous', lift: null });
  assert.equal(classifyVisualStep({ score: 0.99, polarityInverted: false, baseline: null }).verdict, 'vacuous', 'no null frame → no evidence');
  assert.equal(classifyVisualStep({ score: 0.8887, polarityInverted: false, baseline: 0.7538 }).verdict, 'pass');
  assert.equal(classifyVisualStep({ score: 0.9574, polarityInverted: false, baseline: 0.9574 }).verdict, 'fail', 'equal to the null frame = lift 0');
  assert.equal(classifyVisualStep({ score: 0.7, polarityInverted: false, baseline: 0.9 }).verdict, 'fail', 'worse than a wrong frame');
  assert.equal(classifyVisualStep({ score: 0.4, polarityInverted: false, baseline: 0.2 }).verdict, 'fail', 'absolute floor still applies');
  assert.equal(classifyVisualStep({ score: 0.95, polarityInverted: true, baseline: 0.5 }).verdict, 'fail', 'polarity inversion always fails');
  const edge = classifyVisualStep({ score: 0.8 + (1 - 0.8) * MIN_LIFT, polarityInverted: false, baseline: 0.8 });
  assert.equal(edge.verdict, 'pass', 'lift exactly at the threshold passes');
  assert.ok(VACUOUS_BASELINE > 0.9 && MIN_ABSOLUTE_SCORE === 0.55);
  console.log('  ✓ classifyVisualStep: vacuous / lift / floor / polarity');
}

// ── 2. e2e on rendered frames ──────────────────────────────────────────────
const SHELL = (body: string): string => `<!doctype html><html><body style="margin:0;width:1440px;height:900px;overflow:hidden;
  background:radial-gradient(circle at 50% 50%, #8a6f6f 0%, #4fb7ab 28%, #44bfb2 100%);font:14px sans-serif;position:relative">
  <div style="position:absolute;left:24px;top:22px">MADE BY FIXTURE</div><div style="position:absolute;right:24px;top:22px">INDEX</div>${body}</body></html>`;
const tiles = (seed: number): string =>
  Array.from({ length: 14 }, (_, i) => {
    const x = 120 + ((i * 197 + seed * 311) % 1100);
    const y = 90 + ((i * 131 + seed * 173) % 640);
    return `<div style="position:absolute;left:${x}px;top:${y}px;width:${110 + ((i * 37) % 70)}px;height:${70 + ((i * 23) % 50)}px;background:#1f6f66"></div>`;
  }).join('');
const FRAMES: Record<string, string> = {
  hero: SHELL('<div style="position:absolute;left:0;bottom:10px;font:700 150px serif;letter-spacing:-4px">CREATIVE DEV</div>'),
  blank: SHELL(''),
  galleryA: SHELL(tiles(1)),
  galleryB: SHELL(tiles(2)),
};

async function render(browser: Browser, dir: string): Promise<Record<string, string>> {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const out: Record<string, string> = {};
  for (const [name, html] of Object.entries(FRAMES)) {
    await page.setContent(html);
    out[name] = path.join(dir, `${name}.png`);
    await page.screenshot({ path: out[name] });
  }
  await page.close();
  return out;
}

const browser = await chromium.launch({ headless: true });
const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'visual-diff-test-'));
try {
  const png = await render(browser, dir);
  const runWithSummary = async (
    reference: Record<string, string>,
    candidate: Record<string, string>,
    referenceFrames?: Array<{ progress: number; source: 'settled-arm' | 'sweep'; offsetY: number; stable: boolean; waitedMs: number; lastStability: number; threshold: number; settleClass?: string; note?: string; stabilitySeries?: number[] }>,
  ) => {
    const specDir = await fs.mkdtemp(path.join(dir, 'spec-'));
    await fs.ensureDir(path.join(specDir, 'screenshots'));
    const screenshots: Array<{ progress: number; path: string }> = [];
    const shots: Array<{ progress: number; path: string }> = [];
    for (const [progress, file] of Object.entries(reference)) {
      const rel = `screenshots/step_${progress}.png`;
      await fs.copy(file, path.join(specDir, rel));
      screenshots.push({ progress: Number(progress), path: rel });
      shots.push({ progress: Number(progress), path: candidate[progress]! });
    }
    const trace = { screenshots, metadata: { referenceFrames } } as unknown as ProbeOutput;
    const result = await evaluateVisualDiff(browser, specDir, trace, shots);
    return { checks: Object.fromEntries(result.checks.map((c) => [c.name, c])), summary: result.report };
  };
  const run = async (
    reference: Record<string, string>,
    candidate: Record<string, string>,
    referenceFrames?: Array<{ progress: number; source: 'settled-arm' | 'sweep'; offsetY: number; stable: boolean; waitedMs: number; lastStability: number; threshold: number; note?: string }>,
  ) => (await runWithSummary(reference, candidate, referenceFrames)).checks;

  // 2a. Faithful page against an informative reference → pass everywhere.
  {
    const ref = { '0': png.hero!, '0.25': png.galleryA!, '0.75': png.galleryB!, '1': png.blank! };
    const checks = await run(ref, ref);
    assert.equal(checks['visual:0.00']!.status, 'pass', checks['visual:0.00']!.detail);
    assert.equal(checks['visual:0.25']!.status, 'pass', checks['visual:0.25']!.detail);
    assert.equal(checks['visual:0.75']!.status, 'pass', checks['visual:0.75']!.detail);
    console.log('  ✓ faithful candidate passes informative stops');
  }

  // 2b. EMPTY candidate (right chrome, no content) → must FAIL content stops.
  //     Documents why the old absolute gate was blind: raw scores stay ≥ 0.55.
  {
    const ref = { '0': png.hero!, '0.25': png.galleryA!, '0.75': png.galleryB!, '1': png.blank! };
    const empty = { '0': png.blank!, '0.25': png.blank!, '0.75': png.blank!, '1': png.blank! };
    const checks = await run(ref, empty);
    for (const name of ['visual:0.00', 'visual:0.25', 'visual:0.75']) {
      assert.equal(checks[name]!.status, 'fail', `${name}: ${checks[name]!.detail}`);
      const raw = Number(/score=([\d.]+)/.exec(checks[name]!.detail)![1]);
      assert.ok(raw >= MIN_ABSOLUTE_SCORE, `${name}: raw score ${raw} would have PASSED the old absolute gate`);
    }
    console.log('  ✓ empty candidate fails content stops (old absolute gate would pass them)');
  }

  // 2c. Wrong-stop candidate (gallery B shown where gallery A belongs) → fail.
  {
    const ref = { '0': png.hero!, '0.25': png.galleryA!, '0.75': png.galleryB!, '1': png.blank! };
    const swapped = { '0': png.hero!, '0.25': png.galleryB!, '0.75': png.galleryA!, '1': png.blank! };
    const checks = await run(ref, swapped);
    assert.equal(checks['visual:0.25']!.status, 'fail', checks['visual:0.25']!.detail);
    assert.equal(checks['visual:0.75']!.status, 'fail', checks['visual:0.75']!.detail);
    assert.equal(checks['visual:0.00']!.status, 'pass');
    console.log('  ✓ chapter shown at the wrong scroll stop fails');
  }

  // 2d. The madebyigor3 situation: reference stops are blank duplicates.
  //     A "perfect" match there is VACUOUS → vacuous, never pass.
  {
    const ref = { '0': png.hero!, '0.25': png.blank!, '0.5': png.blank!, '0.75': png.blank!, '1': png.galleryA! };
    const checks = await run(ref, ref);
    for (const name of ['visual:0.25', 'visual:0.50', 'visual:0.75']) {
      assert.equal(checks[name]!.status, 'vacuous', `${name}: ${checks[name]!.detail}`);
      assert.match(checks[name]!.detail, /VACUOUS/);
    }
    assert.equal(checks['visual:0.00']!.status, 'pass');
    assert.equal(checks['visual:1.00']!.status, 'pass');
    console.log('  ✓ duplicate/blank reference stops are reported VACUOUS, not pass');
  }

  // 2e. Reference frame itself never settled (two26 hero): the comparison is
  //     contaminated, so even a bad score is NOT evidence. Must be vacuous,
  //     with the raw score preserved in the detail.
  {
    const ref = { '0': png.hero!, '0.5': png.galleryA!, '1': png.galleryB! };
    const wrong = { '0': png.galleryB!, '0.5': png.galleryB!, '1': png.galleryA! };
    const frames = [
      { progress: 0, source: 'settled-arm' as const, offsetY: 0, stable: false, waitedMs: 4000, lastStability: 0.9015, threshold: 0.995, note: 'top frame never reached stability' },
      { progress: 0.5, source: 'settled-arm' as const, offsetY: 900, stable: true, waitedMs: 1200, lastStability: 1, threshold: 0.995 },
      { progress: 1, source: 'settled-arm' as const, offsetY: 1800, stable: true, waitedMs: 1200, lastStability: 1, threshold: 0.995 },
    ];
    const checks = await run(ref, wrong, frames);
    assert.equal(checks['visual:0.00']!.status, 'vacuous', checks['visual:0.00']!.detail);
    assert.match(checks['visual:0.00']!.detail, /REFERENCE-UNSTABLE/);
    assert.match(checks['visual:0.00']!.detail, /score=[\d.]+/, 'raw score must survive the vacuous verdict');
    // Stop dengan referensi stabil tetap dinilai jujur.
    assert.equal(checks['visual:0.50']!.status, 'fail', checks['visual:0.50']!.detail);
    assert.equal(checks['visual:1.00']!.status, 'fail', checks['visual:1.00']!.detail);
    console.log('  ✓ unsettled reference frame is VACUOUS; settled stops still fail honestly');
  }

  // 2f. Bukti kurang panjang ≠ bukti bergerak (two26 0.5/0.75/1): streak 3×
  //     belum tercapai, tetapi frame terakhir identik dan di atas ambang.
  //     Skor tetap dinilai; stop TIDAK boleh menjadi vacuous.
  {
    const ref = { '0': png.hero!, '0.5': png.galleryA!, '1': png.galleryB! };
    const frames = [
      { progress: 0, source: 'settled-arm' as const, offsetY: 0, stable: true, waitedMs: 5000, lastStability: 1, threshold: 0.995 },
      { progress: 0.5, source: 'settled-arm' as const, offsetY: 900, stable: false, waitedMs: 26000, lastStability: 1, threshold: 0.8995 },
      { progress: 1, source: 'settled-arm' as const, offsetY: 1800, stable: false, waitedMs: 20000, lastStability: 0.9975, threshold: 0.8995 },
    ];
    const faithful = await run(ref, ref, frames);
    assert.equal(faithful['visual:0.50']!.status, 'pass', faithful['visual:0.50']!.detail);
    assert.equal(faithful['visual:1.00']!.status, 'pass', faithful['visual:1.00']!.detail);
    assert.match(faithful['visual:0.50']!.detail, /reference provisional/);
    const wrong = await run(ref, { '0': png.hero!, '0.5': png.galleryB!, '1': png.galleryA! }, frames);
    assert.equal(wrong['visual:0.50']!.status, 'fail', 'short-but-settled evidence must still be able to fail a wrong page');
    console.log('  ✓ short stability streak with identical final frames is provisional, not vacuous');
  }

  // 2g. STAGE114A: stop berkelas `worker-canvas` (kanvas WebGL dari Web Worker yang
  //     tidak bisa di-freeze dari main thread) diperlakukan sejajar ambient — vacuous
  //     jujur, bukan unverified; skor mentah tetap ada; stop stabil lain tetap dinilai.
  {
    const ref = { '0': png.hero!, '0.5': png.galleryA!, '1': png.galleryB! };
    const frames = [
      { progress: 0, source: 'settled-arm' as const, offsetY: 0, stable: false, waitedMs: 20000, lastStability: 0.8858, threshold: 0.995, settleClass: 'worker-canvas' as const, note: 'unstable via worker-rendered WebGL canvas (OffscreenCanvas worker; not freezable from main thread)', stabilitySeries: [0.9, 0.88, 0.9, 0.87, 0.89] },
      { progress: 0.5, source: 'settled-arm' as const, offsetY: 900, stable: true, waitedMs: 1200, lastStability: 1, threshold: 0.8838 },
      { progress: 1, source: 'settled-arm' as const, offsetY: 1800, stable: true, waitedMs: 1200, lastStability: 1, threshold: 0.8838 },
    ];    const { checks, summary } = await runWithSummary(ref, ref, frames);
    assert.equal(checks['visual:0.00']!.status, 'vacuous', checks['visual:0.00']!.detail);
    assert.match(checks['visual:0.00']!.detail, /worker-canvas/);
    assert.match(checks['visual:0.00']!.detail, /score=[\d.]+/, 'skor mentah tetap ada pada vacuous worker-canvas');
    assert.equal(checks['visual:0.50']!.status, 'pass');
    assert.equal(checks['visual:1.00']!.status, 'pass');
    const settled = summarizeSettledFrames(frames);
    assert.equal(settled.status, 'vacuous', 'frames settled: worker-canvas → vacuous (bukan unverified)');
    assert.match(settled.detail, /worker-canvas/);
    // Kontrol: tanpa kelas worker-canvas, perilaku lama (unverified) tetap.
    const legacy = summarizeSettledFrames(frames.map((f) => ({ ...f, settleClass: f.settleClass === 'worker-canvas' ? 'unstable' : f.settleClass })));
    assert.equal(legacy.status, 'unverified', 'kontrol: kelas lama tetap unverified');
    console.log('  ✓ STAGE114A worker-canvas stop → vacuous jujur (bukan unverified); stop stabil tetap dinilai; kontrol lama utuh');
  }
  assert.ok(MIN_LIFT > 0 && MIN_LIFT < 1);
} finally {
  await browser.close();
  await fs.remove(dir);
}

console.log('[test] All visual-diff guards passed.');

// ── Near-saturated: kandidat identik-dengan-null tetap TIDAK membawa bukti ──
{
  assert.equal(
    classifyVisualStep({ score: 0.9574, polarityInverted: false, baseline: 0.9574 }).verdict,
    'fail',
    'sama dengan frame null = bukti nihil, di rezim saturasi sekalipun',
  );
  // howvideo 1,00 riil: skor 0,9391 vs null 0,931 — margin 0,8pp di dalam
  // lantai noise terukur (~1,4pp): tidak tersertifikasi, dilaporkan jujur.
  assert.equal(
    classifyVisualStep({ score: 0.9391, polarityInverted: false, baseline: 0.931 }).verdict,
    'fail',
    'margin di dalam lantai noise → tidak tersertifikasi (bukan fail defek)',
  );
  console.log('  ✓ Near-saturated stops keep honest verdicts (noise-floor margins are not evidence)');
}
console.log('[test] All visual-diff guards passed (extended).');
