/**
 * Dua verdict: "cocok dengan trace" dan "terbukti mirip situs hidup" adalah
 * klaim berbeda. Test ini mengunci pemisahan itu, termasuk perlakuan `vacuous`
 * (bukti tidak sah) yang keluar dari denominator pass/fail.
 *
 * Jalankan: tsx src/eval/verdict.test.ts
 */
import assert from 'node:assert/strict';
import type { DemoCheck } from './demo-contract.js';
import { summarizeContract } from './verdict.js';

console.log('[test] Starting verdict.test.ts...');

const check = (name: string, status: DemoCheck['status']): DemoCheck => ({ name, status, detail: '' });

// ── 1. Semua bersih → kedua verdict lulus ──────────────────────────────────
{
  const summary = summarizeContract([
    check('reference: scroll driver', 'pass'),
    check('reference: scroll settle', 'pass'),
    check('reference: frames settled', 'pass'),
    check('coverage: layout contract', 'not-applicable'),
    check('layout:elem_1', 'pass'),
    check('visual:0.50', 'pass'),
    check('runtime errors', 'pass'),
  ]);
  assert.equal(summary.traceConsistent, 'pass');
  assert.equal(summary.referenceFaithful, 'established', summary.referenceFaithfulReason);
  assert.equal(summary.verdict, 'pass');
  console.log('  ✓ all-clean run is both trace-consistent and reference-faithful');
}

// ── 2. Bukti referensi hilang → konsisten boleh, fidelitas tidak ───────────
{
  const summary = summarizeContract([
    check('reference: scroll driver', 'pass'),
    check('reference: scroll settle', 'pass'),
    check('reference: frames settled', 'unverified'),
    check('layout:elem_1', 'pass'),
    check('visual:0.50', 'pass'),
  ]);
  assert.equal(summary.traceConsistent, 'pass');
  assert.equal(summary.referenceFaithful, 'not-established');
  assert.match(summary.referenceFaithfulReason, /frames settled=unverified/);
  // Verdict lama tetap "incomplete": run ini tidak boleh dilaporkan PASS.
  assert.equal(summary.verdict, 'incomplete');
  console.log('  ✓ missing reference evidence blocks the fidelity claim, not the consistency one');
}

// ── 3. Halaman tidak cocok dengan trace-nya sendiri → fidelitas gagal total ─
{
  const summary = summarizeContract([
    check('reference: scroll driver', 'pass'),
    check('reference: frames settled', 'pass'),
    check('layout:elem_28', 'fail'),
    check('visual:0.50', 'pass'),
  ]);
  assert.equal(summary.traceConsistent, 'fail');
  assert.equal(summary.referenceFaithful, 'fail', 'a page that fails its own trace cannot be faithful to the site');
  assert.deepEqual(summary.failedChecks, ['layout:elem_28']);
  console.log('  ✓ trace mismatch voids the fidelity claim outright');
}

// ── 4. VACUOUS bukan lulus, bukan gagal, dan memblokir fidelitas ───────────
{
  const summary = summarizeContract([
    check('reference: scroll driver', 'pass'),
    check('reference: scroll settle', 'pass'),
    check('reference: frames settled', 'unverified'),
    check('layout:elem_3', 'pass'),
    check('visual:0.00', 'vacuous'),
    check('visual:0.50', 'vacuous'),
  ]);
  assert.equal(summary.fail, 0, 'vacuous must never count as a failure');
  assert.equal(summary.pass, 3);
  assert.equal(summary.vacuous, 2);
  assert.deepEqual(summary.vacuousChecks, ['visual:0.00', 'visual:0.50']);
  assert.ok(!summary.failedChecks.includes('visual:0.00'));
  assert.equal(summary.traceConsistent, 'pass', 'unstable reference frames do not make the page inconsistent with its trace');
  assert.equal(summary.referenceFaithful, 'not-established');
  assert.equal(summary.verdict, 'incomplete', 'a vacuous stop still forbids reporting PASS');
  console.log('  ✓ vacuous stops leave pass/fail denominators and block fidelity');
}

// ── 5. Verdict lama tetap sama untuk kasus tanpa vacuous ───────────────────
{
  const summary = summarizeContract([check('layout:elem_2', 'fail'), check('visual:0.5', 'pass')]);
  assert.equal(summary.verdict, 'fail');
  assert.equal(summary.traceConsistent, 'fail');
  console.log('  ✓ legacy verdict unchanged when nothing is vacuous');
}

console.log('[test] All verdict guards passed.');
