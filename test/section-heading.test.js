// Which text in a section counts as its heading.
//
// This decides what the whole section comparison is anchored to: the heading is
// the only string matched against the Figma file, so getting it wrong does not
// produce a slightly worse comparison — it produces the wrong pair, or no pair
// at all and a row reported as "not compared".
//
// The cases below are the ones measured on a real case study page whose markup
// is perfectly ordinary and which the old markup-first rule could not read.
import test from 'node:test';
import assert from 'node:assert/strict';
import { pickHeading, toSection } from '../lib/sections.js';

const cand = (text, fontSize, extra = {}) => ({
  text,
  fontSize,
  isHeading: false,
  fontFamily: 'Indivisible, sans-serif',
  inNav: false,
  ariaHidden: false,
  style: { fontFamily: 'Indivisible, sans-serif', fontSize: `${fontSize}px` },
  rect: { top: 0, left: 0, width: 100, height: 40 },
  ...extra,
});

test('the biggest text wins, even when a real heading tag is smaller', () => {
  // The hero of the measured page: a 16px <h1> logotype above a 68px headline
  // that is a styled div. Matching on "Heylo" sent the comparison at the wrong
  // Figma layer and never looked at the headline.
  const chosen = pickHeading([
    cand('Heylo', 16, { isHeading: true }),
    cand('Launching Heylo into the Low-Carb Spotlight', 68),
  ]);
  assert.equal(chosen.text, 'Launching Heylo into the Low-Carb Spotlight');
});

test('a headline in a div is still a headline', () => {
  // Three sections of that page carried a 40px headline in a div and no heading
  // tag at all, so the old rule found nothing and the rows read "not compared".
  const chosen = pickHeading([cand('The Challenge', 40), cand('With a passion to make a low carb lifestyle', 18)]);
  assert.equal(chosen.text, 'The Challenge');
});

test('at the same size, the heading tag wins', () => {
  const chosen = pickHeading([cand('Sidebar note', 40), cand('Our Strategy', 40, { isHeading: true })]);
  assert.equal(chosen.text, 'Our Strategy');
});

test('at the same size and markup, the one higher up the page wins', () => {
  const chosen = pickHeading([cand('First', 40), cand('Second', 40)]);
  assert.equal(chosen.text, 'First');
});

test('the navigation is not a section heading', () => {
  // The site header's largest text was a 59px icon-font glyph labelled "Menu
  // close icon". Taking the biggest text without this guard would have made it
  // the heading of the first section.
  const chosen = pickHeading([
    cand('Menu close icon', 59, { inNav: true }),
    cand('Case studies', 20, { inNav: true }),
  ]);
  assert.equal(chosen, null);
});

test('an icon font is a picture, not a heading', () => {
  const chosen = pickHeading([
    cand('', 80, { fontFamily: 'FontAwesome' }),
    cand('arrow_forward', 80, { fontFamily: 'Material Icons' }),
    cand('Read the case study', 24),
  ]);
  assert.equal(chosen.text, 'Read the case study');
});

test('a paragraph is not promoted just because it is set large', () => {
  const long = 'A'.repeat(200);
  assert.equal(pickHeading([cand(long, 40)]), null);
});

test('hidden text is never offered, and a section of pictures has no heading', () => {
  // A video or image section: nothing to match on, which is a real answer and
  // the reason those rows are skipped rather than guessed at.
  assert.equal(pickHeading([]), null);
  assert.equal(pickHeading(), null);
  assert.equal(pickHeading([cand('Skip to content', 40, { ariaHidden: true })]), null);
});

test('navigation is kept out of matching too, not just out of the heading', () => {
  // The nav says the same thing on every page and will match a design's menu
  // layer every time. Anchoring a measurement on it means measuring from a
  // sticky header whose height depends on whether the page has been scrolled.
  const navOnly = toSection({
    index: 0, tag: 'header', className: 'wp-block-template-part', top: 0, left: 0,
    height: 93, width: 1920, gapAbove: 0, body: null,
    candidates: [cand('What we do', 20, { inNav: true }), cand('Careers', 20, { inNav: true })],
  });
  assert.equal(navOnly.texts.length, 0, 'nothing here is a section anchor');
  assert.equal(navOnly.headingText, '');
});

test('a section carries its heading into the label, or says what it is instead', () => {
  const withHeading = toSection({
    index: 0, tag: 'div', className: 'wp-block-group alignfull', top: 100, left: 0,
    height: 400, width: 1920, gapAbove: 10, body: null,
    candidates: [cand('The Challenge', 40)],
  });
  assert.equal(withHeading.label, 'div — The Challenge');
  assert.equal(withHeading.headingText, 'The Challenge');
  assert.equal(withHeading.heading.fontSize, '40px');
  assert.ok(withHeading.headingRect, 'the red box needs somewhere to land');

  const without = toSection({
    index: 1, tag: 'div', className: 'wp-block-group alignfull', top: 500, left: 0,
    height: 959, width: 1920, gapAbove: 0, body: null, candidates: [],
  });
  assert.equal(without.label, 'div .wp-block-group');
  assert.equal(without.headingText, '');
  assert.equal(without.heading, null);
  assert.equal(without.headingRect, null);
});
