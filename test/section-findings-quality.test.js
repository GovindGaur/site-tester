// Three corrections to what the design comparison reports, all found by running
// a real stored run (id 53) through the reporting rather than by reading code.
//
// Each one put a wrong sentence in front of a client, so each has a test here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { compareSections, sameFontFamily } from '../lib/sections.js';

const style = (extra = {}) => ({
  fontFamily: 'Sabon LT Pro',
  fontSize: '18px',
  fontWeight: '400',
  color: 'rgb(0, 0, 0)',
  lineHeight: 'normal',
  ...extra,
});

const pageText = (text, left, styleExtra) => ({
  text,
  fontSize: 18,
  style: style(styleExtra),
  rect: { left, top: 0, width: 200, height: 22 },
});

const figmaText = (chars, x, extra = {}) => ({
  chars,
  fontFamily: 'Sabon LT Pro',
  fontSize: 18,
  fontWeight: 400,
  color: { r: 0, g: 0, b: 0 },
  x,
  ...extra,
});

const compare = (pageTexts, figmaTexts) =>
  compareSections(
    [
      {
        label: 'div — How it works',
        top: 0,
        left: 0,
        height: 400,
        width: 1600,
        gapAbove: 0,
        heading: pageTexts[0].style,
        headingText: pageTexts[0].text,
        headingRect: pageTexts[0].rect,
        texts: pageTexts,
      },
    ],
    [{ name: 'How it works', height: 400, gapAbove: 0, texts: figmaTexts }],
    { frameHeight: 1000 }
  ).rows[0];

/* ---------------- 1. Horizontal position is data, not a finding -------------- */

test('a text out of place across the page is measured but not reported', () => {
  // This used to test that the finding named the right text — on run 53 it read
  // "Text starts 0px further left (804px vs 804px)". The check has since been
  // retired: on a later run it reported "Initial Consultation starts 17px further
  // left" about a card built at exactly its drawn size, and clients read every
  // left edge as a defect. The numbers stay, for the Text elements sheet.
  const row = compare(
    [
      pageText('How it works', 804),
      pageText('We bring it in', 490),
      pageText('CHECK HOME VIEWING AVAILABILITY', 776),
    ],
    [
      figmaText('How it works', 804),
      figmaText('We bring it in', 466),
      figmaText('CHECK HOME VIEWING AVAILABILITY', 258),
    ]
  );

  assert.equal(row.flags.includes('x'), false, row.description);
  assert.doesNotMatch(row.description, /further (left|right)|left edge/, row.description);
  assert.equal(row.description, 'Matches the design.');
  const button = row.texts.find((t) => t.text === 'CHECK HOME VIEWING AVAILABILITY');
  assert.equal(button.leftPage, 776, 'the measurement is still there');
  assert.equal(button.leftFigma, 258);
});

/* ---------------- 2. Font names that describe the same typeface -------------- */

test('a foundry prefix does not make it a different font', () => {
  // Run 53 flagged five of six sections on this one pair. normFont already
  // carries a comment about the same false positive from the separator case;
  // this is the same five sections again, a different cause.
  assert.equal(sameFontFamily('linotype-sabon, sans-serif', 'Sabon LT Pro'), true);
  assert.equal(sameFontFamily('owners-xnarrow', 'Owners XNarrow'), true);
  assert.equal(sameFontFamily('Poppins', 'Poppins'), true);
});

test('sharing one word of several is not enough', () => {
  // The majority rule is what stops the stripping from over-matching.
  assert.equal(sameFontFamily('Neue Haas Grotesk', 'Helvetica Neue'), false);
  assert.equal(sameFontFamily('Arial, sans-serif', 'Sabon LT Pro'), false);
});

test('a blank on either side is not a disagreement', () => {
  assert.equal(sameFontFamily('', 'Sabon LT Pro'), null);
  assert.equal(sameFontFamily('Arial', ''), null);
  assert.equal(sameFontFamily(null, undefined), null);
});

test('names that strip to nothing fall back rather than inventing agreement', () => {
  // Every word is a qualifier, so there is no core left to compare on.
  assert.equal(sameFontFamily('Pro Std', 'Regular Book'), false);
});

test('the font flag follows the same rule', () => {
  const same = compare(
    [pageText('Heading', 10, { fontFamily: 'linotype-sabon, sans-serif' })],
    [figmaText('Heading', 10)]
  );
  assert.ok(!same.flags.includes('font'), same.description);

  const different = compare(
    [pageText('Heading', 10, { fontFamily: 'Arial, sans-serif' })],
    [figmaText('Heading', 10)]
  );
  assert.ok(different.flags.includes('font'), different.description);
});

/* ---------------- 3. Line height is measured, not judged --------------------- */

test('line height is no longer a finding but is still measured', () => {
  const row = compare(
    [pageText('Heading', 10, { lineHeight: '22px' })],
    [figmaText('Heading', 10, { lineHeight: 42 })]
  );
  assert.ok(!row.flags.includes('line-height'), row.description);
  assert.ok(!/Line height/.test(row.description || ''), row.description);
  assert.equal(row.texts[0].linePage, 22);
  assert.equal(row.texts[0].lineFigma, 42);
});
