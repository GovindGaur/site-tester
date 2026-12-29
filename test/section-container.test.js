// The content width a layout is built on.
//
// This is the number a designer reads off Figma's dev mode — "this section is
// 1584 wide" — and it is the one thing the comparison had no opinion about at
// all. It is deliberately not a per-section finding: a container repeats down a
// page, so a container that shipped 64px narrow is one fact about the build, not
// fourteen identical rows of it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { compareSections, dominantContainer } from '../lib/sections.js';

test('the container is the width most sections share, not the widest one', () => {
  // A hero with a wider media block does not move the layout's container.
  const got = dominantContainer([
    { left: 168, width: 1584 },
    { left: 168, width: 1584 },
    { left: 60, width: 1800 },
    { left: 168, width: 1584 },
  ]);
  assert.equal(got.width, 1584);
  assert.equal(got.left, 168);
  assert.equal(got.sections, 3);
});

test('half a pixel is the same container', () => {
  const got = dominantContainer([{ left: 168, width: 1584 }, { left: 168, width: 1583 }, { left: 168, width: 1585 }]);
  assert.equal(got.sections, 3, '1583, 1584 and 1585 are one container, not three');
});

test('a page of full-bleed sections has no container to report', () => {
  assert.equal(dominantContainer([null, null]), null);
  assert.equal(dominantContainer([]), null);
});

/* ---------------- Against a design ---------------- */

const secs = (container) => [
  {
    index: 0, label: 'section', top: 0, left: 0, height: 400, width: 1920, gapAbove: 0,
    heading: null, headingText: '', texts: [], container,
  },
  {
    index: 1, label: 'section', top: 400, left: 0, height: 400, width: 1920, gapAbove: 0,
    heading: null, headingText: '', texts: [], container,
  },
];
const fSecs = (container) => [
  { index: 0, name: 'Frame', y: 0, width: 1920, height: 400, gapAbove: 0, heading: null, texts: [], container },
  { index: 1, name: 'Frame', y: 400, width: 1920, height: 400, gapAbove: 0, heading: null, texts: [], container },
];

test('a container that shipped narrower than it was drawn is reported once', () => {
  const out = compareSections(secs({ left: 200, width: 1520 }), fSecs({ left: 168, width: 1584 }), { frameHeight: 800 });
  assert.equal(out.content.pageWidth, 1520);
  assert.equal(out.content.figmaWidth, 1584);
  assert.equal(out.content.widthDiff, -64);
  assert.equal(out.content.leftDiff, 32);
  assert.equal(out.content.off, true);
  // Once, not per row: the rows say nothing about it.
  assert.equal(out.rows.some((r) => r.flags.includes('container')), false);
});

test('a container built as drawn says so', () => {
  const out = compareSections(secs({ left: 168, width: 1584 }), fSecs({ left: 168, width: 1584 }), { frameHeight: 800 });
  assert.equal(out.content.off, false);
  assert.equal(out.content.widthDiff, 0);
});

test('a few pixels is how two tools round a box', () => {
  const out = compareSections(secs({ left: 168, width: 1578 }), fSecs({ left: 168, width: 1584 }), { frameHeight: 800 });
  assert.equal(out.content.off, false, '6px is rounding, not a stylesheet');
});

test('nothing is claimed when either side has no container', () => {
  assert.equal(compareSections(secs(null), fSecs({ left: 168, width: 1584 }), { frameHeight: 800 }).content, null);
  assert.equal(compareSections(secs({ left: 168, width: 1584 }), fSecs(null), { frameHeight: 800 }).content, null);
});
