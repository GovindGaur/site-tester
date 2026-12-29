// Sections that have nothing to match on, and the design structures that make
// height and gap unsafe to compare.
//
// This file used to cover a "Stretch" measurement: the vertical distance between
// the two matched texts either side of a section, reported as a finding when it
// drifted. That was removed — a built page carries more content than the frame in
// some places and less in others, so the distance between two texts is not
// evidence of a defect. Measured on a case study built exactly to its design, it
// flagged seven of eight compared sections while every horizontal measurement
// landed within 3px, and clients read those rows as defects.
//
// What is asserted now is that it stays gone, and that a section with no text is
// reported as what it is: not compared.
import test from 'node:test';
import assert from 'node:assert/strict';
import { compareSections, figmaSectionsAreStacked } from '../lib/sections.js';

// A page section. `top` is where it starts; the heading's rect is what anchors
// it, because that is the text that matched.
const pSec = (index, top, height, text = '', headingTop = null) => ({
  index,
  label: text ? `div — ${text}` : 'div .wp-block-group',
  top,
  left: 0,
  height,
  width: 1920,
  gapAbove: 0,
  heading: text ? { fontFamily: 'Indivisible', fontSize: '40px' } : null,
  headingText: text,
  headingRect: text ? { top: headingTop ?? top, left: 0, width: 400, height: 50 } : null,
  texts: text
    ? [{ text, fontSize: 40, style: { fontFamily: 'Indivisible', fontSize: '40px' }, rect: { top: headingTop ?? top, left: 0, width: 400, height: 50 } }]
    : [],
});

const fSec = (index, y, height, texts = [], gapAbove = 0) => ({
  index,
  name: `Frame ${index}`,
  y,
  width: 1920,
  height,
  gapAbove,
  heading: texts[0] || null,
  texts: texts.map((t) => ({ fontFamily: 'Indivisible', fontSize: 40, ...t })),
});

/* ---------------- Reading the design's structure ---------------- */

test('a frame of overlapping layers is not a stack of sections', () => {
  // Measured on a real design: a background rectangle 14,192px tall inside a
  // 12,524px frame, and children starting 2,244px above the previous one's
  // bottom. Comparing a section's height to one of those is meaningless.
  assert.equal(figmaSectionsAreStacked([fSec(0, 0, 500), fSec(1, 500, 400, [], 0)], 1000), true);
  assert.equal(figmaSectionsAreStacked([fSec(0, 0, 500), fSec(1, 200, 400, [], -300)], 1000), false);
  assert.equal(figmaSectionsAreStacked([fSec(0, 0, 14192), fSec(1, 38, 57, [], -14154)], 12524), false);
  // A card breaking a boundary by a few pixels is still a stack.
  assert.equal(figmaSectionsAreStacked([fSec(0, 0, 500), fSec(1, 490, 400, [], -10)], 1000), true);
});

test('layer heights are not published when the layers are not sections', () => {
  const page = [pSec(0, 0, 400, 'The Challenge'), pSec(1, 400, 900, 'Our Strategy')];
  // One layer holds both headings and is 5,572px tall — the shape that produced
  // "page 393px vs Figma 5572px (-92.9%)" about a page built exactly to spec.
  const figma = [
    fSec(0, 0, 14192, [], 0),
    fSec(1, 100, 5572, [{ chars: 'The Challenge', y: 100 }, { chars: 'Our Strategy', y: 900 }], -14092),
  ];
  const out = compareSections(page, figma, { frameHeight: 12524 });
  assert.equal(out.stacked, false);
  assert.equal(out.rows.some((r) => r.flags.includes('height')), false, 'no height claim off a layer that holds both sections');
  assert.equal(out.rows.some((r) => r.flags.includes('gap')), false);
  assert.equal(out.rows[0].heightFigma, '—');
});

/* ---------------- Sections with no text of their own ---------------- */

const PAGE = [
  pSec(0, 0, 400, 'The Challenge', 100),
  pSec(1, 400, 900), // a video: no text at all
  pSec(2, 1300, 400, 'Our Strategy', 1400),
];
const FIGMA = (strategyY) => [
  fSec(0, 0, 3000, [
    { chars: 'The Challenge', y: 100 },
    { chars: 'Our Strategy', y: strategyY },
  ]),
];

test('a section with no text is reported as not compared, not measured by distance', () => {
  // Page: 100 → 1400 is 1300. Figma: 100 → 1700 is 1600. That 300px used to be
  // a finding on the video section. It is a legitimate difference in how much
  // content the built page carries, so nothing is claimed about it at all.
  const out = compareSections(PAGE, FIGMA(1700), { frameHeight: 3000 });
  const video = out.rows[1];
  assert.equal(video.compared, false);
  assert.equal(video.flags.length, 0, 'no finding may be raised off vertical distance');
  assert.match(video.description, /Not compared/);
  // An unmatched row can no longer carry a finding of any kind. That is what
  // `measuredOff` counted, and it is why "4 of 9 differ" once read "13 of 9".
  assert.equal(out.rows.some((r) => !r.compared && r.flags.length), false);
});

// Overlapping children, so the frame is not read as a stack and height/gap are
// withheld — which leaves vertical distance as the only thing that could still
// raise a finding. If anything fires here, the stretch check came back.
const UNSTACKED = (strategyY) => [
  fSec(0, 0, 3000, [
    { chars: 'The Challenge', y: 100 },
    { chars: 'Our Strategy', y: strategyY },
  ]),
  fSec(1, 38, 57, [], -2962),
];

test('a large vertical difference is still not a finding', () => {
  // The whole point of the removal: a page running well short of the frame is
  // ordinary, and the size of the difference does not make it a defect. 2600
  // is the shape that flagged seven of eight sections on a verified page.
  for (const strategyY of [1400, 1425, 1700, 2600]) {
    const out = compareSections(PAGE, UNSTACKED(strategyY), { frameHeight: 3000 });
    assert.equal(out.stacked, false, 'fixture must withhold height, or this proves nothing');
    assert.equal(
      out.rows.some((r) => r.flags.length),
      false,
      `a stretch ${strategyY - 100 - 1300}px off the design raised a finding`
    );
  }
});

test('the stretch numbers are gone from the payload, not just from the sheet', () => {
  // They were dropped from the API response and the Excel column together. A
  // field left behind here is one a future report would quietly start showing.
  const out = compareSections(PAGE, FIGMA(1700), { frameHeight: 3000 });
  for (const row of out.rows) {
    for (const key of ['spanPage', 'spanFigma', 'spanDiff', 'spanFrom', 'spanTo']) {
      assert.equal(key in row, false, `${key} is still on the row`);
    }
  }
  assert.equal('measured' in out, false);
  assert.equal('measuredOff' in out, false);
});

test('an unmatched section above the first match reads the same as any other', () => {
  const page = [pSec(0, 0, 400), ...PAGE.map((s, i) => ({ ...s, index: i + 1 }))];
  const out = compareSections(page, FIGMA(1700), { frameHeight: 3000 });
  assert.match(out.rows[0].description, /Not compared/);
  assert.equal(out.rows[0].flags.length, 0);
});

test('type findings still fire — only the vertical check went', () => {
  // The removal must not have taken the real checks with it.
  const page = [pSec(0, 0, 400, 'The Challenge', 100)];
  const figma = [
    fSec(0, 0, 3000, [{ chars: 'The Challenge', y: 100, fontFamily: 'Helvetica', fontSize: 64, x: 600, width: 400 }]),
  ];
  const out = compareSections(page, figma, { frameHeight: 3000 });
  assert.ok(out.rows[0].flags.includes('font'), out.rows[0].description);
  assert.ok(out.rows[0].flags.includes('font-size'), out.rows[0].description);
  // Horizontal position was retired later, on its own — see section-box.test.js.
  assert.equal(out.rows[0].flags.includes('x'), false, out.rows[0].description);
});
