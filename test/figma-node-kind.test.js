// The automated comparison refuses a Figma link that has nothing in it to compare against.
import test from 'node:test';
import assert from 'node:assert/strict';
import { assertComparableNode } from '../lib/figmacompare.js';

test('a link to a single layer is refused, naming the layer', () => {
  // Measured: a background rectangle's link produced a report saying "No differences were found".
  assert.throws(() => assertComparableNode({ name: 'Rectangle 84', type: 'RECTANGLE' }), /“Rectangle 84” \(rectangle\), not a frame/);
});

test('a frame with no text in it is refused', () => {
  const frame = { name: 'Banner', type: 'FRAME', children: [{ type: 'RECTANGLE' }, { type: 'TEXT', visible: false }] };
  assert.throws(() => assertComparableNode(frame), /has no text in it/);
});

test('a frame with text passes', () => {
  assert.doesNotThrow(() => assertComparableNode({ name: 'Homepage', type: 'FRAME', children: [{ type: 'GROUP', children: [{ type: 'TEXT' }] }] }));
});
