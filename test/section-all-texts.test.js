// Every text in a section, not just the one it was matched on.
//
// compareSections used to judge a section by its anchor — the first of its texts
// that matched a Figma layer, tried largest first. Family, size, weight, line
// height, colour and horizontal position all described that single string, while
// the sheet was headed "Sections" and the column "Issue description".
//
// So a section whose heading was drawn correctly passed in silence with its body
// copy in the wrong font at the wrong size, and a client read a one-text sample
// as a verdict on the section. These tests pin the difference.
import test from 'node:test';
import assert from 'node:assert/strict';
import { compareSections, groupTextFlag } from '../lib/sections.js';

const style = (family, size, extra = {}) => ({
  fontFamily: family,
  fontSize: size + 'px',
  fontWeight: '400',
  color: 'rgb(0, 0, 0)',
  lineHeight: 'normal',
  ...extra,
});

const pageText = (text, family, size, extra) => ({
  text,
  fontSize: size,
  style: style(family, size, extra),
  rect: { left: 10, top: 0, width: 200, height: size + 4 },
});

const figmaText = (chars, family, size, extra = {}) => ({
  chars,
  fontFamily: family,
  fontSize: size,
  fontWeight: 400,
  color: { r: 0, g: 0, b: 0 },
  x: 10,
  ...extra,
});

/** One section on the page and one in Figma, holding the texts given. */
const compare = (pageTexts, figmaTexts) =>
  compareSections(
    [
      {
        label: 'Hero',
        top: 0,
        left: 0,
        height: 400,
        width: 1200,
        gapAbove: 0,
        heading: pageTexts[0].style,
        headingText: pageTexts[0].text,
        headingRect: pageTexts[0].rect,
        texts: pageTexts,
      },
    ],
    [{ name: 'Hero', height: 400, gapAbove: 0, texts: figmaTexts }],
    { frameHeight: 1000 }
  ).rows[0];

test('body copy in the wrong font is a finding even when the heading is right', () => {
  // The gap this whole change exists to close. Before it, this section passed.
  const row = compare(
    [
      pageText('Home Viewing Service', 'Sabon LT Pro', 48),
      pageText('Let us bring the sofa to you', 'Wrong Font', 18),
      pageText('Check home viewing availability', 'Wrong Font', 16),
    ],
    [
      figmaText('Home Viewing Service', 'Sabon LT Pro', 48),
      figmaText('Let us bring the sofa to you', 'Sabon LT Pro', 18),
      figmaText('Check home viewing availability', 'Sabon LT Pro', 16),
    ]
  );

  assert.ok(row.flags.includes('font'), row.description);
  assert.equal(row.textsCompared, 3);
  assert.equal(row.textsTotal, 3);
  // The heading itself is clean — the finding comes from the other two.
  assert.deepEqual(row.texts[0].flags, []);
  assert.ok(row.texts[1].flags.includes('font'));
  assert.ok(row.texts[2].flags.includes('font'));
});

test('a section where every text agrees stays clean', () => {
  const row = compare(
    [pageText('Hero heading', 'Sabon LT Pro', 48), pageText('Some body copy here', 'Sabon LT Pro', 18)],
    [figmaText('Hero heading', 'Sabon LT Pro', 48), figmaText('Some body copy here', 'Sabon LT Pro', 18)]
  );
  assert.deepEqual(row.flags, [], row.description);
  assert.equal(row.textsCompared, 2);
});

test('the description states a shared difference once, with a count', () => {
  // A font substitution is one @font-face affecting everything. Reported per
  // text, a fourteen-text section is fourteen identical lines.
  const row = compare(
    [
      pageText('Hero heading', 'Wrong Font', 48),
      pageText('Some body copy here', 'Wrong Font', 18),
      pageText('And a third line of it', 'Wrong Font', 18),
    ],
    [
      figmaText('Hero heading', 'Sabon LT Pro', 48),
      figmaText('Some body copy here', 'Sabon LT Pro', 18),
      figmaText('And a third line of it', 'Sabon LT Pro', 18),
    ]
  );
  const mentions = row.description.match(/Font family:/g) || [];
  assert.equal(mentions.length, 1, row.description);
  assert.match(row.description, /3 of 3 texts/);
});

test('a text that matches nothing is counted, not guessed at', () => {
  const row = compare(
    [pageText('Hero heading', 'Sabon LT Pro', 48), pageText('Copy that is not in the design', 'Wrong Font', 18)],
    [figmaText('Hero heading', 'Sabon LT Pro', 48)]
  );
  assert.equal(row.textsTotal, 2, 'both texts are on the page');
  assert.equal(row.textsCompared, 1, 'only one had a counterpart');
  // The unmatched one contributes no finding: never compared is not a pass and
  // is not a failure, and the counts are what make the silence visible.
  assert.deepEqual(row.flags, []);
});

test('an ambiguous fragment is still refused', () => {
  // The guard that stops a section being paired with the footer: a *fragment*
  // counts only when it is most of what it matched and lives in exactly one
  // Figma section. It has to survive matching every text, not just the first.
  const row = compareSections(
    [
      {
        label: 'Hero',
        top: 0,
        left: 0,
        height: 400,
        width: 1200,
        gapAbove: 0,
        heading: style('Wrong Font', 18),
        headingText: 'Read more about our service',
        headingRect: { left: 10, top: 0, width: 100, height: 20 },
        texts: [pageText('Read more about our service', 'Wrong Font', 18)],
      },
    ],
    [
      { name: 'A', height: 400, gapAbove: 0, texts: [figmaText('Read more about our services', 'Sabon LT Pro', 18)] },
      { name: 'B', height: 400, gapAbove: 0, texts: [figmaText('Read more about our services!', 'Sabon LT Pro', 18)] },
    ],
    { frameHeight: 1000 }
  ).rows[0];

  assert.equal(row.compared, false, 'the same words in two Figma sections, so not compared');
  assert.deepEqual(row.flags, []);
});

test('an exact duplicate in two Figma sections is not guessed at either', () => {
  // This used to pin an asymmetry: the fragment rule above checked for
  // ambiguity, the exact-match branch took whichever layer came first. It was
  // called near-harmless for type, but position is not type — measured on a real
  // run, a "Call 24/7" button was compared with another "Call 24/7" 4,300px
  // above it and reported 219px out, with the other button's colour as a
  // second finding. Exact and fragment matches now obey the same rule.
  const row = compareSections(
    [
      {
        label: 'Hero',
        top: 0,
        left: 0,
        height: 400,
        width: 1200,
        gapAbove: 0,
        heading: style('Wrong Font', 18),
        headingText: 'Read more about it',
        headingRect: { left: 10, top: 0, width: 100, height: 20 },
        texts: [pageText('Read more about it', 'Wrong Font', 18)],
      },
    ],
    [
      { name: 'A', height: 400, gapAbove: 0, texts: [figmaText('Read more about it', 'Sabon LT Pro', 18)] },
      { name: 'B', height: 400, gapAbove: 0, texts: [figmaText('Read more about it', 'Sabon LT Pro', 18)] },
    ],
    { frameHeight: 1000 }
  ).rows[0];

  assert.equal(row.compared, false, 'the same words in two Figma sections, so not compared');
  assert.deepEqual(row.flags, []);
});

test('the row still carries the anchor in its flat fields', () => {
  // Four consumers read these — the Excel columns, the Compare screen, the
  // annotator and the stored run. They keep meaning the section's largest
  // matched text, so none of them had to change.
  const row = compare(
    [pageText('Hero heading', 'Wrong Font', 48), pageText('Some body copy here', 'Wrong Font', 18)],
    [figmaText('Hero heading', 'Sabon LT Pro', 48), figmaText('Some body copy here', 'Sabon LT Pro', 18)]
  );
  assert.equal(row.fontPage, 'Wrong Font');
  assert.equal(row.fontFigma, 'Sabon LT Pro');
  assert.equal(row.sizePage, 48, 'the largest text, not the body copy');
  assert.equal(row.sizeFigma, 48);
});

test('groupTextFlag names the commonest difference and counts the rest', () => {
  const rows = [
    { flags: ['font'], fontPage: 'Wrong', fontFigma: 'Sabon' },
    { flags: ['font'], fontPage: 'Wrong', fontFigma: 'Sabon' },
    { flags: ['font'], fontPage: 'Other', fontFigma: 'Sabon' },
    { flags: [], fontPage: 'Sabon', fontFigma: 'Sabon' },
  ];
  const g = groupTextFlag(rows, 'font', 'fontPage', 'fontFigma');
  assert.equal(g.count, 3);
  assert.equal(g.total, 4);
  assert.equal(g.page, 'Wrong', 'the pair most texts report');
  assert.equal(g.others, 1, 'and one differing another way');
  assert.equal(groupTextFlag(rows.slice(3), 'font', 'fontPage', 'fontFigma'), null);
});
