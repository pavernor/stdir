import assert from 'node:assert/strict';
import { assessMotionMutation, injectIndependentMotion } from './stage72-motion-mutation.js';
import type { CompactElement } from '../src/probe/types.js';

const host: CompactElement = {
  id: 'host', tag: 'div', role: 'media', rect: [0, 0, 100, 100],
  states: [{ s: 0, y: 0, v: 1, lm: [0, 0] }, { s: 1, y: 0, v: 1, lm: [0, 0] }],
};
const content: CompactElement = {
  id: 'content', tag: 'video', role: 'media', rect: [0, 0, 100, 100], p: 'host',
  states: [{ s: 0, y: 0, v: 1, lm: [0, 0] }, { s: 1, y: 0, v: 1, lm: [0, 0] }],
};

const applied = injectIndependentMotion([host, content], 'content', 60);
assert.equal(applied.statesChanged, true);
assert.equal(applied.reason, null);
assert.deepEqual(applied.elements.find((element) => element.id === 'content')?.states.at(-1)?.lm, [0, 60]);

const missing = injectIndependentMotion([host], 'content', 60);
assert.equal(missing.statesChanged, false);
assert.equal(missing.reason, 'TARGET_MISSING');

const unchanged = injectIndependentMotion([host, content], 'content', 0);
assert.equal(unchanged.statesChanged, false);
assert.equal(unchanged.reason, 'STATES_UNCHANGED');

const target = {
  hostId: 'host',
  contentId: 'content',
  readiness: 'OBSERVED' as const,
  ref: { motion: 0 },
  gen: { motion: 0, mode: 'canonical' as const },
};
const mutatedEntry = { ...target, gen: { ...target.gen, motion: 20 } };
const assessed = assessMotionMutation(target, mutatedEntry, applied, [{
  type: 'MEDIA_MOTION_DECOUPLING', target: 'host', severity: 'MEDIUM',
  expected: 'coupled', actual: '20', diagnosis: 'test',
}], 60);
assert.equal(assessed.observed, 'FIRE');
assert.equal(assessed.evidence.applied, true);

console.log('[test] stage72-motion-mutation guard passed');
