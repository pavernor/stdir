import assert from 'node:assert/strict';
import { coalesceTextStacks } from './react-generator.js';
import type { STDIRNode } from '../dsl/types.js';

console.log('[test] Starting react-generator.test.ts...');

function textNode(id: string, top: number, horizontal = 'left-[40px]'): STDIRNode {
  return {
    id,
    tag: 'h2',
    kind: 'leaf',
    role: 'text',
    layout: { position: 'absolute', inset: `top-[${top}px] ${horizontal}`, zIndex: 10 },
    sizing: { width: '400px' },
    content: id,
    children: [],
  };
}

// -------------------------------------------------------------
// Test 1: consecutive absolute text nodes are coalesced into one flex-col stack
// -------------------------------------------------------------
{
  const root: STDIRNode = {
    id: 'root',
    kind: 'container',
    role: 'section',
    children: [textNode('elem_1', 200), textNode('elem_2', 270), textNode('elem_3', 330)],
  };

  const coalesced = coalesceTextStacks(root);
  assert.equal(coalesced.children.length, 1, 'three text nodes must collapse into one stack');
  const stack = coalesced.children[0] as STDIRNode;
  assert.equal(stack.id, 'elem_1__stack', 'stack id derives from the first child');
  assert.equal(stack.layout?.display, 'flex', 'stack is a flex container');
  assert.equal(stack.layout?.direction, 'col', 'stack flows vertically');
  assert.equal(stack.layout?.gap, '65px', 'gap is the median of [70,60] => 65');
  assert.equal(stack.layout?.position, 'absolute', 'stack keeps absolute anchoring');
  assert.equal(stack.layout?.inset, 'top-[200px] left-[40px]', 'stack anchors at the first child');
  assert.equal(stack.children.length, 3, 'all three nodes moved under the stack');
  for (const child of stack.children) {
    assert.equal(child.layout?.position, undefined, `${child.id} must be in flow (no absolute)`);
    assert.equal(child.layout?.inset, undefined, `${child.id} must not keep rigid insets`);
  }
}

// -------------------------------------------------------------
// Test 2: overlapping absolute text nodes (intentional layering) are NOT coalesced
// -------------------------------------------------------------
{
  const root: STDIRNode = {
    id: 'root',
    kind: 'container',
    role: 'section',
    children: [textNode('elem_1', 200), textNode('elem_2', 180)],
  };

  const coalesced = coalesceTextStacks(root);
  assert.equal(coalesced.children.length, 2, 'negative delta means intentional overlap; keep siblings');
  assert.equal(coalesced.children[0]?.layout?.position, 'absolute', 'first node unchanged');
  assert.equal(coalesced.children[1]?.layout?.position, 'absolute', 'second node unchanged');
}

// -------------------------------------------------------------
// Test 3: non-text absolute siblings and flows are untouched
// -------------------------------------------------------------
{
  const media: STDIRNode = {
    id: 'elem_9',
    tag: 'img',
    kind: 'leaf',
    role: 'media',
    layout: { position: 'absolute', inset: 'top-[100px] left-[10px]', zIndex: 5 },
    children: [],
  };
  const root: STDIRNode = {
    id: 'root',
    kind: 'container',
    role: 'section',
    children: [media, textNode('elem_1', 300)],
  };
  const coalesced = coalesceTextStacks(root);
  assert.equal(coalesced.children.length, 2, 'single text node does not form a stack');
  assert.equal(coalesced.children[0]?.id, 'elem_9', 'media sibling preserved');
  assert.equal(coalesced.children[1]?.layout?.position, 'absolute', 'lone text node stays absolute');
}

// -------------------------------------------------------------
// Test 4: same-row (delta 0) and distant (delta > 220) siblings are NOT stacked
// -------------------------------------------------------------
{
  const root: STDIRNode = {
    id: 'root',
    kind: 'container',
    role: 'section',
    children: [textNode('elem_1', 200), textNode('elem_2', 200), textNode('elem_3', 3000)],
  };
  const coalesced = coalesceTextStacks(root);
  assert.equal(coalesced.children.length, 3, 'same-row and distant text nodes must stay independent');
  for (const child of coalesced.children) {
    assert.equal(child.layout?.position, 'absolute', `${child.id} stays absolute`);
  }
}

// -------------------------------------------------------------
// Test 5: different horizontal anchors are NOT stacked
// -------------------------------------------------------------
{
  const root: STDIRNode = {
    id: 'root',
    kind: 'container',
    role: 'section',
    children: [textNode('elem_1', 200, 'left-[40px]'), textNode('elem_2', 280, 'right-[40px]')],
  };
  const coalesced = coalesceTextStacks(root);
  assert.equal(coalesced.children.length, 2, 'left and right anchored text must not stack vertically');
}

console.log('[test] All react-generator tests passed successfully!');