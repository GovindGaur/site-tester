// The rest of what a design says about a piece of text, and where it sits.
//
// Family and size were being compared; weight, line height and colour were being
// read off both sides and then thrown away, and nothing at all looked across the
// page — so a container drawn at 1584 that shipped at 1520 passed in silence.
// Each check below only fires when both sides actually state the thing, because
// a blank on one side is not a difference.
import test from 'node:test';
import assert from 'node:assert/strict';
import { compareSections, lineHeightPx, normColour, normWeight } from '../lib/sections.js';

/* ---------------- Reading the two alphabets ---------------- */

test('a weight is a number whichever way it is spelled', () => {
  assert.equal(normWeight('bold'), 700);
  assert.equal(normWeight('normal'), 400);
  assert.equal(normWeight('700'), 700);
  assert.equal(normWeight(400), 400);
  assert.equal(normWeight(''), null);
  assert.equal(normWeight('lighter'), 300);
});

test('a colour is a colour whether it arrives as rgb or hex', () => {
  assert.equal(normColour('rgb(255, 255, 255)'), '#ffffff');
  assert.equal(normColour('#FFF'), '#ffffff');
  assert.equal(normColour('rgba(26, 26, 26, 1)'), '#1a1a1a');
  // All but invisible: being animated in, or a screen-reader label.
  assert.equal(normColour('rgba(255, 255, 255, 0.1)'), '');
  assert.equal(normColour('transparent'), '');
});

test('a line height only counts when it is stated in pixels', () => {
  assert.equal(lineHeightPx('68px'), 68);
  assert.equal(lineHeightPx(68), 68);
  assert.equal(lineHeightPx('normal'), null, 'the browser deciding is not a number to disagree with');
  assert.equal(lineHeightPx('1.4'), null);
});

/* ---------------- The comparison ---------------- */

const page = (style, rect) => [
  {
    index: 0, label: 'section', top: 0, left: 0, height: 400, width: 1920, gapAbove: 0,
    heading: style, headingText: 'The Challenge', headingRect: rect,
    texts: [{ text: 'The Challenge', fontSize: 40, style, rect }],
  },
];
const figma = (text) => [
  {
    index: 0, name: 'Frame 19', y: 0, width: 1920, height: 400, gapAbove: 0, heading: null,
    texts: [{ chars: 'The Challenge', fontFamily: 'Indivisible', fontSize: 40, y: 0, x: 168, width: 959, ...text }],
  },
];
const STYLE = { fontFamily: 'Indivisible', fontSize: '40px', fontWeight: '400', color: 'rgb(255,255,255)', lineHeight: '48px' };
const RECT = { top: 0, left: 168, width: 959, height: 50 };
const flagsOf = (p, f) => compareSections(p, f, { frameHeight: 1000 }).rows[0];

test('a heading set at the wrong weight is a finding', () => {
  const row = flagsOf(page({ ...STYLE, fontWeight: '400' }, RECT), figma({ fontWeight: 700 }));
  assert.ok(row.flags.includes('weight'), row.description);
  assert.match(row.description, /Font weight: Figma is 700 but the page is 400/);
});

test('a variable font a step off the named weight is not', () => {
  const row = flagsOf(page({ ...STYLE, fontWeight: '450' }, RECT), figma({ fontWeight: 400 }));
  assert.equal(row.flags.includes('weight'), false);
});

test('colour is compared, not just read', () => {
  const row = flagsOf(
    page({ ...STYLE, lineHeight: '56px', color: 'rgb(200, 200, 200)' }, RECT),
    figma({ lineHeight: 48, color: '#ffffff' })
  );
  assert.ok(row.flags.includes('colour'), row.description);
  assert.match(row.description, /Text colour: Figma is #ffffff but the page is #c8c8c8/);
});

test('line height is measured but is no longer a finding', () => {
  // Asked for: on a real run it fired on four of six sections, and a page that
  // sets its own leading against a design that states one is a difference
  // somebody chose rather than a fault. The numbers still travel — they are in
  // the Text elements sheet — so only the claim that it is wrong went away.
  const row = flagsOf(
    page({ ...STYLE, lineHeight: '56px' }, RECT),
    figma({ lineHeight: 48 })
  );
  assert.equal(row.flags.includes('line-height'), false);
  assert.ok(!/Line height/.test(row.description || ''), row.description);
  // Still measured, on the text row where the detail lives.
  assert.equal(row.texts[0].linePage, 56);
  assert.equal(row.texts[0].lineFigma, 48);
});

test('what neither side states is never reported', () => {
  const row = flagsOf(
    page({ fontFamily: 'Indivisible', fontSize: '40px', lineHeight: 'normal' }, RECT),
    figma({ lineHeight: null, color: '' })
  );
  assert.equal(row.flags.includes('line-height'), false);
  assert.equal(row.flags.includes('colour'), false);
  assert.equal(row.flags.includes('weight'), false);
});

/* ---------------- Across the page ---------------- */

test('where a text starts across the page is measured but not judged', () => {
  // 1584 drawn, 1520 built: the text starts 32px further in on each side. This
  // used to be a finding; it was retired because clients read every left edge
  // as a defect. A container that shipped narrower is still caught — by its
  // width, in the content box (see section-container.test.js).
  const row = flagsOf(page(STYLE, { ...RECT, left: 200 }), figma({ x: 168 }));
  assert.equal(row.flags.includes('x'), false, row.description);
  assert.doesNotMatch(row.description, /further (left|right)/);
  assert.equal(row.leftPage, 200);
  assert.equal(row.leftFigma, 168);
});

test('text box width is neither judged nor reported', () => {
  // A Figma text layer set to a fixed width states that box; one set to hug
  // states its glyphs; a page states whatever the CSS produced — so these
  // disagreed on text laid out exactly as drawn. It was shown-but-never-judged,
  // which is the shape that costs somebody an explanation: a client reading
  // "883 / 875 (+8)" under a column headed Issue description asks for a fix that
  // does not exist. Horizontal position is still measured, by leftPage.
  for (const w of [700, 1584]) {
    const row = flagsOf(page(STYLE, { ...RECT, width: w }), figma({ width: 959 }));
    assert.equal(row.flags.includes('width'), false, row.description);
    assert.equal('widthPage' in row, false, 'width must not come back into the payload');
    assert.equal('widthFigma' in row, false);
    assert.equal(row.leftPage, RECT.left, 'position is still measured');
  }
});

test('text parked off the canvas is not compared to anything', () => {
  // A footer marquee sits at -1,540px and the design's own layer at -29px. Both
  // are off the edge on purpose, and the 1,511px between them is not a finding.
  const row = flagsOf(page(STYLE, { ...RECT, left: -1540 }), figma({ x: -29 }));
  assert.equal(row.flags.includes('x'), false, row.description);
});

test('a colour no eye can tell apart from the design is not a finding', async () => {
  const { colourDistance } = await import('../lib/sections.js');
  assert.ok(colourDistance('#888888', '#898989') < 3);
  assert.ok(colourDistance('#000000', '#ffffff') > 3);
  assert.ok(colourDistance('#cdcdcd', '#000000') > 3);
});
