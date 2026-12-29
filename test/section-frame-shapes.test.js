// Telling a Figma frame's sections apart from its scenery.
//
// Every visible direct child used to be taken as a section. A real design does
// not look like that: it carries backgrounds drawn behind the whole layout, and
// groups that hold several sections at once. Both read as "sections" that
// swallow their neighbours, figmaSectionsAreStacked then refuses the entire
// frame, and height and gap are withheld on every section — silently.
//
// Measured on a real run: 15 Figma children against 8 page sections, `stacked`
// false, every heightFigma and gapFigma reported as the — sentinel, and nothing
// anywhere saying so. These tests pin each frame shape, and the sentence that
// now explains the cases still withheld.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFigmaSections, figmaSectionsAreStacked, compareSections } from '../lib/sections.js';

const box = (y, h, w = 1200) => ({ x: 0, y, width: w, height: h });

/** A frame child. `text` makes it draw its own text, which is what a section does. */
const child = (name, y, h, text) => ({
  name,
  visible: true,
  absoluteBoundingBox: box(y, h),
  children: text
    ? [
        {
          type: 'TEXT',
          visible: true,
          characters: text,
          style: { fontSize: 20, fontFamily: 'Indivisible' },
          absoluteBoundingBox: box(y + 5, 20),
        },
      ]
    : [],
});

const group = (name, y, h, kids) => ({
  name,
  visible: true,
  absoluteBoundingBox: box(y, h),
  children: kids,
});

const frame = (kids, h) => ({ name: 'Frame', absoluteBoundingBox: box(0, h), children: kids });

const namesOf = (doc) => parseFigmaSections(doc).sections.map((s) => s.name);
const stackedOf = (doc) => {
  const p = parseFigmaSections(doc);
  return figmaSectionsAreStacked(p.sections, p.frameHeight);
};

test('a plain stack is unchanged', () => {
  const f = frame([child('A', 0, 300, 'a'), child('B', 300, 300, 'b'), child('C', 600, 300, 'c')], 900);
  assert.deepEqual(namesOf(f), ['A', 'B', 'C']);
  assert.equal(stackedOf(f), true);
});

test('a full-height background is scenery, not a section', () => {
  // The measured case. One rectangle behind the design used to cost the height
  // and gap comparison on every section in the frame.
  const f = frame(
    [child('BG', 0, 900), child('A', 0, 300, 'a'), child('B', 300, 300, 'b'), child('C', 600, 300, 'c')],
    900
  );
  assert.deepEqual(namesOf(f), ['A', 'B', 'C'], 'the backdrop is dropped');
  assert.equal(stackedOf(f), true, 'and what is left reads as a stack');
});

test('a textless wrapper is opened, not counted as one section', () => {
  // Dropping it would lose three real sections with it.
  const f = frame(
    [
      child('Hdr', 0, 100, 'h'),
      group('Wrapper', 100, 900, [child('A', 100, 300, 'a'), child('B', 400, 300, 'b'), child('C', 700, 300, 'c')]),
    ],
    1000
  );
  assert.deepEqual(namesOf(f), ['Hdr', 'A', 'B', 'C']);
  assert.equal(stackedOf(f), true);
});

test('a section that merely holds a couple of cards is left alone', () => {
  // The rule has to stop somewhere, or every section with two cards in it gets
  // taken apart. A container only counts as a wrapper when its children are the
  // substance of it.
  const f = frame(
    [
      child('A', 0, 300, 'a'),
      // Two cards filling a fraction of their parent: the parent is a section.
      group('Section with cards', 300, 300, [child('c1', 310, 40, 'x'), child('c2', 360, 40, 'y')]),
      child('B', 600, 300, 'b'),
    ],
    900
  );
  assert.deepEqual(namesOf(f), ['A', 'Section with cards', 'B']);
});

test('genuinely overlapping sections are still refused', () => {
  // The guard exists for a reason and must survive: comparing a section against
  // a layer that is not the same block produced a confident "92.9% shorter".
  const f = frame([child('A', 0, 400, 'a'), child('B', 200, 400, 'b')], 800);
  assert.deepEqual(namesOf(f), ['A', 'B'], 'neither holds two siblings, so neither is scenery');
  assert.equal(stackedOf(f), false);
});

test('a single-child frame is unchanged', () => {
  const f = frame([child('Only', 0, 500, 'x')], 500);
  assert.deepEqual(namesOf(f), ['Only']);
  assert.equal(stackedOf(f), true);
});

/* ---------------- Saying why, when it is still withheld ---------------- */

const figmaSection = (name, y, h, gapAbove) => ({
  name,
  y,
  height: h,
  gapAbove,
  texts: [{ chars: 'text ' + name, fontFamily: 'Indivisible', fontSize: 20, fontWeight: 400, color: { r: 0, g: 0, b: 0 }, x: 10 }],
});

const STYLE = { fontFamily: 'Indivisible', fontSize: '20px', fontWeight: '400', color: 'rgb(0, 0, 0)', lineHeight: 'normal' };
const pageSection = () => ({
  label: 'S',
  top: 0,
  left: 0,
  height: 300,
  width: 1200,
  gapAbove: 0,
  heading: STYLE,
  headingText: 'text A',
  headingRect: { left: 10, top: 0, width: 50, height: 20 },
  texts: [{ text: 'text A', fontSize: 20, style: STYLE, rect: { left: 10, top: 0, width: 50, height: 20 } }],
});

test('nothing is said when height and gap were actually compared', () => {
  const out = compareSections([pageSection()], [figmaSection('A', 0, 300, 0), figmaSection('B', 300, 300, 0)], {
    frameHeight: 900,
  });
  assert.equal(out.stackedReason, null);
});

test('when they are withheld, the reason says so in one sentence', () => {
  // The whole point: a column of — with no explanation reads as "no difference
  // found", which is the opposite of what it means.
  const overlap = compareSections([pageSection()], [figmaSection('A', 0, 400, 0), figmaSection('B', 200, 400, -200)], {
    frameHeight: 900,
  });
  assert.match(overlap.stackedReason, /height and gap were not compared/i);
  assert.match(overlap.stackedReason, /overlaps the one above/);

  const tooTall = compareSections([pageSection()], [figmaSection('A', 0, 2000, 0), figmaSection('B', 300, 300, 0)], {
    frameHeight: 900,
  });
  assert.match(tooTall.stackedReason, /taller than the frame itself/);
});
