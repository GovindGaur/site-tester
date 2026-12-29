// Which Figma layer a page section is paired with.
//
// Every number in the Sections sheet hangs off this one decision. A missed match
// throws a section away as "not compared"; a wrong match is worse, because it
// reports a real-looking height difference between two things that were never
// the same block. Both failures were measured on a live comparison of a page
// built exactly to its design, and both are pinned down here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { compareSections, matchFigmaText, normFont, normText } from '../lib/sections.js';

const fText = (chars, si = 0, fontSize = 40) => ({ chars, fontSize, fontFamily: 'Indivisible', _si: si });

/* ---------------- Spelling ---------------- */

test('a design and a page spelling the same words differently still match', () => {
  // Measured: the page renders "NEXT UP…" as one ellipsis character, the Figma
  // layer is typed "NEXT UP..." with three dots. Nothing else differed, and the
  // section was reported as having no match in the design at all.
  assert.equal(normText('NEXT UP…'), normText('NEXT UP...'));
  assert.equal(normText('“They’re”'), normText('"They\'re"'));
  assert.equal(normText('low carb'), normText('low carb'));
  assert.equal(normText('A — B'), normText('a - b'));
  assert.equal(normText('  Say   Hello  '), 'say hello');
});

test('the ellipsis alone is enough to pair a section with its layer', () => {
  const hit = matchFigmaText([{ text: 'NEXT UP…' }], [fText('NEXT UP...')]);
  assert.ok(hit, 'this is the whole bug, measured on a real page');
  assert.equal(hit.figma.chars, 'NEXT UP...');
});

test('a webfont and the design naming the same family are the same family', () => {
  // Measured: five sections using exactly the design's font were reported as
  // using the wrong one, because the page loads it as "owners-xnarrow" and Figma
  // calls it "Owners XNarrow". The separator is not part of the name.
  assert.equal(normFont('owners-xnarrow, sans-serif'), normFont('Owners XNarrow'));
  assert.equal(normFont('"Helvetica Neue", Arial'), normFont('Helvetica_Neue'));
  assert.notEqual(normFont('Indivisible'), normFont('Owners XNarrow'));
});

/* ---------------- Wrong pairs ---------------- */

test('a fragment buried in a much longer string is not a match', () => {
  // Measured: a section whose largest text was "Paid Media" matched the footer,
  // which lists it among a dozen services. The section was then compared against
  // the footer's geometry and reported thousands of pixels out.
  const footer = fText('Paid Media SEO Content Strategy Web Design Branding Analytics', 5);
  assert.equal(matchFigmaText([{ text: 'Paid Media' }], [footer]), null);
});

test('one word inside a longer text is a label inside its value, not a fragment of it', () => {
  // Measured on hf4you: the selected option "No Headboard" (17px bold) took the design's "Headboard" label (13px) and was
  // reported as "17px where the design has 13px" and "700 where the design has 400".
  assert.equal(matchFigmaText([{ text: 'No Headboard' }], [fText('Headboard')]), null);
  assert.equal(matchFigmaText([{ text: 'Headboard' }], [fText('No Headboard')]), null, 'the other way round too');
  // A fragment of several words is still a fragment.
  assert.ok(matchFigmaText([{ text: 'Our Strategy for growt' }], [fText('Our Strategy for growth')]));
});

test('the same fragment in two sections is ambiguous, so neither is claimed', () => {
  const a = fText('Our Strategy for growth', 1);
  const b = fText('Our Strategy for growth', 2);
  assert.equal(matchFigmaText([{ text: 'Our Strategy for growt' }], [a, b]), null);
});

test('the same exact words in two sections are ambiguous too, with nothing to settle them', () => {
  // Exact matches used to skip the rule above and take the first layer in the
  // file. A short label like "Call 24/7" is exactly what repeats down a design.
  const a = fText('Call 24/7', 1);
  const b = fText('Call 24/7', 2);
  assert.equal(matchFigmaText([{ text: 'Call 24/7' }], [a, b]), null);
});

test('exact twins inside one section are still a match', () => {
  // Both answers are the same section, so nothing about the pairing is a guess.
  const hit = matchFigmaText([{ text: 'Call 24/7' }], [fText('Call 24/7', 4), fText('Call 24/7', 4)]);
  assert.ok(hit);
  assert.equal(hit.figma._si, 4);
});

test('a repeated label is measured against the copy in its own section', () => {
  // Measured on a real run: the closing "Ready to Discuss Your Case?" section's
  // "Call 24/7" button was compared with another "Call 24/7" 4,300px above it.
  // The report said "219px further right (332px vs 113px)" and called the white
  // button text wrong because the other button's was dark. Its own copy sits at
  // 348px with white text.
  const style = (weight, color) => ({
    fontFamily: 'Poppins',
    fontSize: '16px',
    fontWeight: weight,
    color,
    lineHeight: 'normal',
  });
  const figma = (chars, x, color, fontSize = 16) => ({
    chars,
    fontFamily: 'Poppins',
    fontSize,
    fontWeight: 600,
    color,
    x,
  });
  const white = { r: 1, g: 1, b: 1 };
  const dark = { r: 0x21 / 255, g: 0x29 / 255, b: 0x36 / 255 };
  const heading = {
    text: 'Ready to Discuss Your Case?',
    fontSize: 36,
    style: { ...style('600', 'rgb(33, 41, 54)'), fontSize: '36px' },
    rect: { left: 318, top: 0, width: 500, height: 44 },
  };
  const button = {
    text: 'Call 24/7',
    fontSize: 16,
    style: style('600', 'rgb(255, 255, 255)'),
    rect: { left: 348, top: 120, width: 80, height: 20 },
  };
  const { rows } = compareSections(
    [
      {
        label: 'CTA',
        top: 0,
        left: 0,
        height: 370,
        width: 1651,
        gapAbove: 0,
        heading: heading.style,
        headingText: heading.text,
        headingRect: heading.rect,
        texts: [heading, button],
      },
    ],
    [
      { name: 'Button', height: 60, gapAbove: 0, texts: [figma('Call 24/7', 113, dark)] },
      {
        name: 'Frame 29',
        height: 370,
        gapAbove: 0,
        texts: [figma('Ready to Discuss Your Case?', 318, dark, 36), figma('Call 24/7', 348, white)],
      },
    ],
    { frameHeight: 1000 }
  );
  const call = rows[0].texts.find((t) => t.text === 'Call 24/7');
  assert.ok(call, 'the button is still compared, against the right layer');
  assert.equal(call.leftFigma, 348);
  assert.deepEqual(call.flags, [], rows[0].description);
  assert.deepEqual(rows[0].flags, [], rows[0].description);
});

test('copy rewritten after the design does not match, and should not', () => {
  // The two share their first 44 characters and then say different things. This
  // is a real content difference, and reporting "no match" is the honest answer.
  const figma = fText('“They’re an agency that has really helped me build my startup ecommerce business ”');
  const page = { text: '“They’re an agency that has really helped me build my brand and drive sales. From social to SEO, they’ve got it covered.”' };
  assert.equal(matchFigmaText([page], [figma]), null);
});

/* ---------------- Beyond the heading ---------------- */

test('a section is matched on a smaller text when its biggest matches nothing', () => {
  // Its largest text is a label the design does not carry; the text beneath it
  // is the one the design titles the section with. Refusing to look past the
  // biggest text threw this section away.
  const hit = matchFigmaText(
    [
      { text: 'Paid Media', fontSize: 62 },
      { text: 'How we made it happen', fontSize: 52 },
    ],
    [fText('How we made it happen', 3, 52)]
  );
  assert.ok(hit);
  assert.equal(hit.page.text, 'How we made it happen');
});

test('the font compared is the text that matched, not whatever is biggest', () => {
  const page = [
    {
      index: 0,
      label: 'section',
      top: 0,
      left: 0,
      height: 500,
      width: 1920,
      gapAbove: 0,
      heading: { fontFamily: 'Poster Display', fontSize: '62px' },
      headingText: 'Paid Media',
      texts: [
        { text: 'Paid Media', fontSize: 62, style: { fontFamily: 'Poster Display', fontSize: '62px' } },
        { text: 'How we made it happen', fontSize: 52, style: { fontFamily: 'Indivisible', fontSize: '52px' } },
      ],
    },
  ];
  const figma = [
    {
      index: 0,
      name: 'Frame 13',
      y: 0,
      width: 1920,
      height: 500,
      gapAbove: 0,
      heading: null,
      texts: [{ chars: 'How we made it happen', fontFamily: 'Indivisible', fontSize: 52 }],
    },
  ];
  const out = compareSections(page, figma);
  assert.equal(out.compared, 1);
  // Poster Display vs Indivisible would have been reported as a font difference
  // even though those two strings were never the same piece of text.
  assert.equal(out.rows[0].flags.length, 0, out.rows[0].description);
  assert.equal(out.rows[0].fontPage, 'Indivisible');
  assert.equal(out.rows[0].sizePage, 52);
});

test('a section measured by an older build still matches on its heading alone', () => {
  // `texts` is new. A cached result from before it existed has only a heading,
  // and must not silently stop matching.
  const page = [
    {
      index: 0, label: 'section', top: 0, left: 0, height: 500, width: 1920, gapAbove: 0,
      heading: { fontFamily: 'Indivisible', fontSize: '48px' }, headingText: 'SAY HELLO',
    },
  ];
  const figma = [
    { index: 0, name: 'footer', y: 0, width: 1920, height: 500, gapAbove: 0, heading: null,
      texts: [{ chars: 'SAY HELLO', fontFamily: 'Indivisible', fontSize: 48 }] },
  ];
  assert.equal(compareSections(page, figma).compared, 1);
});

/* ---------------- Position ---------------- */

// Measured on a live run: every one of 8 findings came from a text paired with a layer elsewhere.
const pageAt = (text, left, top, extra = {}) => ({
  text,
  fontSize: 15,
  style: { fontFamily: 'Effra', fontSize: '15px', fontWeight: '400', color: 'rgb(0, 0, 0)', lineHeight: 'normal', ...extra },
  rect: { left, top, width: 100, height: 20 },
  boxTop: top,
});
const figmaAt = (chars, x, y, color = { r: 0, g: 0, b: 0 }, fontSize = 15) => ({
  chars, x, y, width: 100, fontFamily: 'Effra', fontSize, fontWeight: 400, color: color && toHex(color),
});
const toHex = (c) => '#' + [c.r, c.g, c.b].map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join('');
const section = (label, top, height, texts) => ({
  label, top, left: 0, height, width: 1920, gapAbove: 0,
  heading: texts[0].style, headingText: texts[0].text, headingRect: texts[0].rect, texts,
});
const white = { r: 1, g: 1, b: 1 };

test('a footer link is not compared with the header link of the same name', () => {
  const { rows } = compareSections(
    [section('footer', 6500, 650, [pageAt('Subscribe for news', 60, 6574, { fontSize: '34px', color: 'rgb(255, 255, 255)' }), pageAt('Beds', 1155, 6647, { color: 'rgb(205, 205, 205)' })])],
    [
      { name: 'Header', height: 100, gapAbove: 0, texts: [figmaAt('Beds', 255, 30)] },
      { name: 'Footer', height: 650, gapAbove: 0, texts: [figmaAt('Subscribe for news', 60, 6570, white, 34)] },
    ],
    { frameHeight: 7200 }
  );
  assert.equal(rows[0].texts.find((t) => t.text === 'Beds'), undefined);
  assert.deepEqual(rows[0].flags, [], rows[0].description);
});

test('a button is not compared with the same label in the next section down', () => {
  const { rows } = compareSections(
    [section('hero', 0, 900, [pageAt('Up to 20% off', 653, 406), pageAt('Shop beds', 914, 663, { color: 'rgb(255, 255, 255)' })])],
    [
      { name: 'Hero', height: 900, gapAbove: 0, texts: [figmaAt('Up to 20% off', 652, 403), figmaAt('SHOP NOW', 916, 661, white)] },
      { name: 'Beds', height: 900, gapAbove: 0, texts: [figmaAt('SHOP BEDS', 815, 1752)] },
    ],
    { frameHeight: 2000 }
  );
  assert.deepEqual(rows[0].flags, [], rows[0].description);
});

test('a fragment match is refused when it sits somewhere else entirely', () => {
  const { rows } = compareSections(
    [section('carousel', 1064, 934, [pageAt('Affordable luxury beds', 60, 1181), pageAt('Shop ottoman beds', 1500, 1750)])],
    [
      { name: 'Hero', height: 200, gapAbove: 0, texts: [figmaAt('Ottoman Beds', 870, 550, white, 29)] },
      { name: 'Carousel', height: 934, gapAbove: 0, texts: [figmaAt('Affordable luxury beds', 60, 1180)] },
    ],
    { frameHeight: 2000 }
  );
  assert.equal(rows[0].texts.length, 1);
  assert.deepEqual(rows[0].flags, [], rows[0].description);
});

test('twins in one section are told apart by where they sit', () => {
  const { rows } = compareSections(
    [section('advice', 5500, 800, [pageAt('Inspiration & Advice', 60, 5553), pageAt('Sleep Advice', 111, 6161, { color: 'rgb(255, 255, 255)' })])],
    [{
      name: 'Advice', height: 800, gapAbove: 0,
      texts: [figmaAt('Inspiration & Advice', 60, 5562), figmaAt('SLEEP ADVICE', 1329, 5721, { r: 0.536, g: 0.536, b: 0.536 }), figmaAt('SLEEP ADVICE', 111, 6163, white)],
    }],
    { frameHeight: 7200 }
  );
  const t = rows[0].texts.find((x) => x.text === 'Sleep Advice');
  assert.equal(t.leftFigma, 111);
  assert.deepEqual(rows[0].flags, [], rows[0].description);
});

test('a real difference on a text in the right place is still reported', () => {
  const { rows } = compareSections(
    [section('hero', 0, 900, [pageAt('Up to 20% off', 653, 406), pageAt('Shop now', 915, 663, { color: 'rgb(0, 0, 0)', fontSize: '12px' })])],
    [{ name: 'Hero', height: 900, gapAbove: 0, texts: [figmaAt('Up to 20% off', 652, 403), figmaAt('SHOP NOW', 916, 661, white)] }],
    { frameHeight: 2000 }
  );
  assert.ok(rows[0].flags.includes('colour'), rows[0].description);
  assert.ok(rows[0].flags.includes('font-size'), rows[0].description);
});

test('a design text is paired with one page text, and exact matches go first', () => {
  // Measured: "No Storage" (the selected value) took the "STORAGE" label the "Storage" label had already matched.
  const figma = [{ name: 'Product', height: 900, gapAbove: 0, texts: [figmaAt('STORAGE', 1471, 510), figmaAt('2 Drawers', 1471, 531)] }];
  const { rows } = compareSections(
    [section('product', 0, 900, [pageAt('No Storage', 1471, 539, { color: 'rgb(0, 0, 0)' }), pageAt('Storage', 1471, 518)])],
    figma,
    { frameHeight: 900 }
  );
  const pairs = Object.fromEntries(rows[0].texts.map((t) => [t.text, t.figmaText]));
  assert.equal(pairs['Storage'], 'STORAGE');
  assert.notEqual(pairs['No Storage'], 'STORAGE');
});
