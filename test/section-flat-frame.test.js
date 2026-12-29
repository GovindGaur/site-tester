// A flat Figma frame, its loose content, and the page sections paired with it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFigmaSections, figmaBands, compareSections, figmaSectionsAreStacked, canvasParts } from '../lib/sections.js';

const W = 1920;
const black = { r: 0, g: 0, b: 0, a: 1 };
const solid = (color = black) => [{ type: 'SOLID', color }];
const rect = (name, x, y, w, h, extra = {}) => ({ name, type: 'RECTANGLE', visible: true, absoluteBoundingBox: { x, y, width: w, height: h }, fills: solid(), ...extra });
const text = (characters, x, y, extra = {}) => ({
  name: characters,
  type: 'TEXT',
  visible: true,
  characters,
  absoluteBoundingBox: { x, y, width: 200, height: 30 },
  style: { fontFamily: 'Effra', fontSize: 26, fontWeight: 400, lineHeightPx: 30 },
  fills: solid(),
  ...extra,
});
const frame = (children, h) => ({ name: 'Homepage', type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width: W, height: h }, children });

// Full-bleed backgrounds with the content in between left loose on the canvas, plus icons that overlap.
const FLAT = frame(
  [
    rect('Hero bg', 0, 0, W, 900),
    text('Up to 20% off', 652, 400, { style: { fontFamily: 'Ogg', fontSize: 102, fontWeight: 400, lineHeightPx: 120 } }),
    text('Free Samples', 430, 1100),
    rect('Ellipse', 453, 1000, 108, 108),
    rect('Vector', 470, 1020, 40, 40),
    rect('Vector', 470, 1030, 40, 10),
    rect('Footer bg', 0, 1400, W, 600),
    text('Beds\nMattresses\nHeadboards', 1147, 1500, { style: { fontFamily: 'Effra', fontSize: 15, fontWeight: 300, lineHeightPx: 38 } }),
  ],
  2000
);

test('a flat frame is read as bands between its full-bleed layers', () => {
  assert.deepEqual(
    figmaBands(FLAT).map((b) => [b.name, b.top, b.bottom]),
    [
      ['Hero bg', 0, 900],
      ['Between Hero bg and Footer bg', 900, 1400],
      ['Footer bg', 1400, 2000],
    ]
  );
  const parsed = parseFigmaSections(FLAT);
  assert.deepEqual(parsed.sections.map((s) => s.height), [900, 500, 600]);
  assert.equal(figmaSectionsAreStacked(parsed.sections, parsed.frameHeight), true);
});

test('loose text is kept in the band it sits in, so it can still be matched', () => {
  const { sections } = parseFigmaSections(FLAT);
  assert.ok(sections[0].texts.some((t) => t.chars === 'Up to 20% off'));
  assert.ok(sections[1].texts.some((t) => t.chars === 'Free Samples'));
});

test('a multi-line text layer offers each line where it sits', () => {
  const lines = parseFigmaSections(FLAT).sections[2].texts.filter((t) => !t.chars.includes(' '));
  assert.deepEqual(lines.map((t) => [t.chars, t.y]), [['Beds', 1500], ['Mattresses', 1538], ['Headboards', 1576]]);
});

test('a layer whose every character overrides its base style is compared in the override', () => {
  // Measured: the footer credit's base font was "Elza", used by none of its characters.
  const chars = 'Store Name\nSite credits';
  const credit = text(chars, 60, 1900, {
    style: { fontFamily: 'Elza', fontSize: 15, fontWeight: 400, lineHeightPx: 24 },
    characterStyleOverrides: Array(chars.length).fill(25),
    styleOverrideTable: { 25: { fontFamily: 'Effra CC VF', fontWeight: 300 } },
  });
  const t = parseFigmaSections(frame([rect('Footer bg', 0, 1800, W, 200), credit], 2000)).sections[0].texts;
  assert.ok(t.every((x) => x.fontFamily === 'Effra CC VF' && x.fontWeight === 300 && !x.mixed), JSON.stringify(t));
});

test('a layer that really mixes styles is matched but its type is not judged', () => {
  const mixed = text('Big small', 60, 1900, {
    characterStyleOverrides: [0, 0, 0, 0, 7, 7, 7, 7, 7],
    styleOverrideTable: { 7: { fontSize: 12 } },
  });
  const { sections } = parseFigmaSections(frame([rect('bg', 0, 1800, W, 200), mixed], 2000));
  const page = [{
    label: 'x', top: 1800, left: 0, height: 200, width: W, gapAbove: 0,
    texts: [{ text: 'Big small', fontSize: 40, style: { fontFamily: 'Other', fontSize: '40px', fontWeight: '400', color: 'rgb(0,0,0)' }, rect: { left: 60, top: 1900, width: 200, height: 30 }, boxTop: 1900 }],
  }];
  const row = compareSections(page, sections, { frameHeight: 2000 }).rows[0];
  assert.equal(row.compared, true);
  assert.deepEqual(row.flags, [], row.description);
});

/* ---------------- Pairing page sections with bands ---------------- */

const style = (extra = {}) => ({ fontFamily: 'Effra', fontSize: '26px', fontWeight: '400', color: 'rgb(0, 0, 0)', lineHeight: 'normal', ...extra });
const pt = (t, left, top, extra) => ({ text: t, fontSize: 26, style: style(extra), rect: { left, top, width: 200, height: 30 }, boxTop: top });
const sec = (label, top, height, texts, gapAbove = 0) => ({ label, top, left: 0, height, width: W, gapAbove, texts });
const band = (name, y, height, texts, gapAbove = 0) => ({
  name, y, height, width: W, gapAbove,
  texts: texts.map(([chars, x, ty, color = '#000000']) => ({ chars, x, y: ty, width: 200, fontFamily: 'Effra', fontSize: 26, fontWeight: 400, color })),
});

test('a band holding two page sections is not compared in height with either', () => {
  // The design draws "products" and "Free Samples" on one white stretch; the page splits it in two.
  const figma = [
    band('Hero', 0, 900, [['Hero', 60, 100]]),
    band('Between', 900, 1500, [['Products', 60, 1000], ['Free Samples', 430, 2100]]),
    band('Footer', 2400, 600, [['Footer', 60, 2500]]),
  ];
  const page = [
    sec('hero', 0, 900, [pt('Hero', 60, 100)]),
    sec('products', 900, 880, [pt('Products', 60, 1000)]),
    sec('samples', 1780, 620, [pt('Free Samples', 430, 2100)]),
    sec('footer', 2400, 600, [pt('Footer', 60, 2500)]),
  ];
  const out = compareSections(page, figma, { frameHeight: 3000 });
  assert.deepEqual(out.rows.map((r) => r.flags), [[], [], [], []], out.rows.map((r) => r.description).join(' | '));
  assert.equal(out.rows[1].heightFigma, '—');
  assert.equal(out.rows[2].heightFigma, '—');
  assert.equal(out.rows[3].heightFigma, 600);
  assert.match(out.stackedReason, /not compared for 2 sections/);
});

test('a strip the page has and the design folds into the header costs neither a finding', () => {
  // Measured: the announcement bar sits beside <header> on the page and inside the header frame in Figma.
  const figma = [band('Header', 0, 138, [['Search', 1597, 30], ['Free UK Delivery', 901, 99]]), band('Hero', 138, 926, [['Hero', 652, 403]])];
  const page = [
    sec('header', 0, 78, [pt('Search', 1595, 29)]),
    sec('announcement', 78, 60, [pt('Free UK Delivery', 900, 99)]),
    sec('hero', 138, 926, [pt('Hero', 652, 403)]),
  ];
  const out = compareSections(page, figma, { frameHeight: 1064 });
  assert.deepEqual(out.rows.map((r) => r.flags), [[], [], []], out.rows.map((r) => r.description).join(' | '));
  assert.equal(out.rows[2].heightFigma, 926);
  assert.equal(out.rows[2].gapFigma, '—', 'the section above shares its block, so the gap between them is not the design\'s');
});

test('a section anchored on a twin far from where its neighbours sit is matched again near them', () => {
  // Measured: the hero showed another slide, so its only match was the next section's "SHOP BEDS", 1,089px down.
  const figma = [
    band('Header', 0, 138, [['Search', 1597, 30]]),
    band('Hero', 138, 926, [['Up to 20% off', 652, 403], ['SHOP NOW', 916, 661, '#ffffff']]),
    band('Carousel', 1064, 934, [['Affordable luxury beds', 60, 1192], ['SHOP BEDS', 815, 1752]]),
  ];
  const page = [
    sec('header', 0, 78, [pt('Search', 1595, 29)]),
    sec('hero', 138, 926, [pt('Crafted in Britain', 591, 406), pt('Shop beds', 914, 663, { color: 'rgb(255, 255, 255)' })]),
    sec('carousel', 1064, 934, [pt('Affordable luxury beds', 60, 1181)]),
  ];
  const out = compareSections(page, figma, { frameHeight: 2000 });
  const hero = out.rows[1];
  assert.equal(hero.figmaName, 'Hero');
  assert.deepEqual(hero.texts.map((t) => t.figmaText), ['SHOP NOW']);
  assert.deepEqual(hero.flags, [], hero.description);
});

test('placeholder copy is compared by position, on type but not colour', () => {
  // The design's card shows "Falcon Divan Bed" and a red sale price; the live product has its own name and is not on sale.
  const figma = [
    band('Top', 0, 1000, [['Top', 60, 100]]),
    band('Products', 1000, 900, [['Falcon Divan Bed', 666, 1800], ['From £000', 666, 1830, '#e6323e']]),
    band('Bottom', 1900, 600, [['Bottom', 60, 2000]]),
  ];
  const page = (titleSize) => [
    sec('top', 0, 1000, [pt('Top', 60, 100)]),
    sec('products', 1000, 900, [pt('Chelsea Grid Bed', 666, 1798, { fontSize: titleSize }), pt('From £359.00', 666, 1828)]),
    sec('bottom', 1900, 600, [pt('Bottom', 60, 2000)]),
  ];
  const clean = compareSections(page('26px'), figma, { frameHeight: 2500 }).rows[1];
  assert.equal(clean.figmaName, 'Products');
  assert.equal(clean.texts.length, 2);
  assert.deepEqual(clean.flags, [], clean.description);
  const wrong = compareSections(page('34px'), figma, { frameHeight: 2500 }).rows[1];
  assert.deepEqual(wrong.flags, ['font-size'], wrong.description);
});

test('two page texts on one spot are stacked slides, and neither is paired by position', () => {
  const figma = [band('A', 0, 500, [['A', 60, 100]]), band('Hero', 500, 500, [['Drawn slide', 600, 700]]), band('C', 1000, 500, [['C', 60, 1100]])];
  const page = [
    sec('a', 0, 500, [pt('A', 60, 100)]),
    sec('hero', 500, 500, [pt('Slide one', 600, 700), pt('Slide two', 600, 700)]),
    sec('c', 1000, 500, [pt('C', 60, 1100)]),
  ];
  assert.equal(compareSections(page, figma, { frameHeight: 1500 }).rows[1].compared, false);
});

test('a line break in the design and none on the page is the same text', () => {
  // A <br> reaches textContent as nothing; "comfort,\nnight" in Figma reads as "comfort, night".
  const figma = [band('Hero', 0, 900, [['Luxurious comfort,\nnight after night.'.replace('\n', ' '), 108, 100]])];
  const page = [sec('hero', 0, 900, [pt('Luxurious comfort,night after night.', 108, 98)])];
  assert.equal(compareSections(page, figma, { frameHeight: 900 }).rows[0].compared, true);
});

test('a section drawn as two blocks is compared with both together', () => {
  // Measured on a mobile frame: the image and the text panel are two blocks (365 + 512), the page section is one (878).
  const figma = [
    band('Above', 0, 500, [['Above', 16, 100]]),
    band('Image', 500, 365, []),
    band('Panel', 865, 512, [['Better sleep', 17, 900]]),
    band('Below', 1377, 500, [['Below', 16, 1400]]),
  ];
  const page = (h) => [
    sec('above', 0, 500, [pt('Above', 16, 100)]),
    sec('better sleep', 500, h, [pt('Better sleep', 17, 900)]),
    sec('below', 500 + h, 500, [pt('Below', 16, 900 + h - 377)]),
  ];
  const ok = compareSections(page(878), figma, { frameHeight: 1877 }).rows[1];
  assert.equal(ok.heightFigma, 877);
  assert.deepEqual(ok.flags, [], ok.description);
  const tall = compareSections(page(1028), figma, { frameHeight: 1877 }).rows[1];
  assert.ok(tall.flags.includes('height'), tall.description);
});

test('a block with no drawn edges is not compared in height', () => {
  // Measured on a product page: the band between two full-bleed layers began 101px above its heading; the page section began at it.
  const figma = [
    band('Above', 0, 500, [['Above', 60, 100]]),
    { ...band('Between', 500, 975, [['You might also like', 60, 601], ['Falcon Divan Bed', 70, 1297]]), drawn: false },
    band('Below', 1475, 500, [['Below', 60, 1575]]),
  ];
  const page = [
    sec('above', 0, 500, [pt('Above', 60, 100)]),
    sec('also like', 500, 869, [pt('You might also like', 60, 500), pt('Falcon Divan Bed', 60, 1191)]),
    sec('below', 1369, 500, [pt('Below', 60, 1469)]),
  ];
  const out = compareSections(page, figma, { frameHeight: 1975 });
  assert.equal(out.rows[1].heightFigma, '—');
  assert.deepEqual(out.rows[1].flags, [], out.rows[1].description);
  assert.match(out.stackedReason, /drawn on the bare canvas/);
});

test('a design section the page has nothing for is reported as missing', () => {
  const figma = [
    band('Samples', 0, 600, [['Free Samples', 430, 300]]),
    band('Reviews', 600, 800, [['What our customers say', 771, 700], ['John Doe', 104, 900]]),
    band('Also like', 1400, 900, [['You might also like', 60, 1500]]),
  ];
  figma[1].texts[0].fontSize = 30;
  const page = [
    sec('samples', 0, 600, [pt('Free Samples', 430, 300)]),
    sec('also like', 600, 900, [pt('You might also like', 60, 700)]),
  ];
  const out = compareSections(page, figma, { frameHeight: 2300 });
  assert.deepEqual(out.missing.map((m) => [m.name, m.heading, m.after, m.before]), [['Reviews', 'What our customers say', 0, 1]]);

  const withReviews = [page[0], sec('reviews', 600, 800, [pt('Customer reviews', 771, 700)]), { ...page[1], top: 1400, texts: [pt('You might also like', 60, 1500)] }];
  assert.deepEqual(compareSections(withReviews, figma, { frameHeight: 2300 }).missing, [], 'a page section in its place, even one worded differently, is not missing');
});

test('a missing design section is found past a page section that matched nothing', () => {
  // Measured on hf4you's product page: an empty section between the reviews and "You might also like" matched nothing, so
  // neither pair around it had both sides, and the design's FAQs block — which the page does not have — was never looked at.
  const figma = [
    band('Reviews', 0, 700, [['Why Our Customers Trust Us', 60, 100]]),
    band('FAQs', 700, 800, [['FAQs', 860, 800], ['What is an ottoman divan bed?', 540, 900]]),
    band('Also like', 1500, 1000, [['You might also like', 60, 1600]]),
  ];
  figma[1].texts[0].fontSize = 30;
  const page = [
    sec('reviews', 0, 700, [pt('Why Our Customers Trust Us', 60, 100)]),
    sec('spacer', 700, 105, []),
    sec('also like', 805, 1000, [pt('You might also like', 60, 905)]),
  ];
  const out = compareSections(page, figma, { frameHeight: 2500 });
  assert.deepEqual(out.missing.map((m) => [m.name, m.heading, m.after, m.before]), [['FAQs', 'FAQs', 0, 2]]);

  // The same page with an FAQ section worded differently in that place: there, so not missing.
  const withFaq = [page[0], sec('questions', 700, 800, [pt('Common questions', 860, 800)]), { ...page[2], top: 1500, texts: [pt('You might also like', 60, 1600)] }];
  assert.deepEqual(compareSections(withFaq, figma, { frameHeight: 2500 }).missing, []);
});

test('sections drawn one under another on bare canvas are each found missing on their own', () => {
  // Measured on hf4you's category design: three sections with no background of their own came out as one 2377px block,
  // and the report named only its first heading. A page with the FAQs but not the other two would have reported nothing.
  const canvas = {
    ...band('Between Frame 56 and Group 2358', 3080, 2377, [
      ['Ottoman Beds FAQs', 860, 3189],
      ['What is an ottoman divan bed?', 540, 3300],
      ['Ottoman Divan Beds with Maximum Storage', 211, 4107],
      ['Unlike traditional beds with drawers', 211, 4250],
      ['Designed for Everyday Living', 1100, 4870],
      ['Ottoman beds are designed to make the most of your space', 1100, 4990],
    ]),
    drawn: false,
    // The image beside "Designed for Everyday Living" starts 170px above its heading.
    spans: [[3189, 3250], [3300, 3780], [4016, 4560], [4107, 4180], [4700, 5300], [4870, 4950], [4990, 5100]],
  };
  for (const t of canvas.texts) if (!/^(What|Unlike|Ottoman beds)/.test(t.chars)) t.fontSize = 48;
  const figma = [band('Reviews', 2374, 706, [['Why Our Customers Trust Us', 60, 2493]]), canvas, band('Newsletter', 5457, 400, [['Join our Newsletter', 700, 5500]])];
  const page = [
    sec('reviews', 2374, 706, [pt('Why Our Customers Trust Us', 60, 2493)]),
    sec('newsletter', 3080, 400, [pt('Join our Newsletter', 700, 3123)]),
  ];
  const missing = compareSections(page, figma, { frameHeight: 6636 }).missing;
  assert.deepEqual(missing.map((m) => m.heading), ['Ottoman Beds FAQs', 'Ottoman Divan Beds with Maximum Storage', 'Designed for Everyday Living']);
  // Cut where nothing is drawn, so each part's picture holds the whole of its section and none of the next.
  const third = missing[2];
  assert.ok(third.y <= 4700, `"Designed for Everyday Living" starts above its image, not at ${third.y}`);
  assert.ok(missing[1].y + missing[1].height <= 4700, 'and the part before it stops short of that image');

  // The FAQs on the page, worded as designed: only the other two are missing.
  const withFaq = [page[0], sec('faqs', 3080, 700, [pt('Ottoman Beds FAQs', 860, 3189)]), { ...page[1], top: 5457, texts: [pt('Join our Newsletter', 700, 5500)] }];
  assert.deepEqual(
    compareSections(withFaq, figma, { frameHeight: 6636 }).missing.map((m) => m.heading),
    ['Ottoman Divan Beds with Maximum Storage', 'Designed for Everyday Living']
  );
});

test('a strip the design draws as its own section is found missing with one line of text', () => {
  // Measured on hf4you's category design: the "Up to 20% Off All Ottoman Beds" banner is a 58px strip with one 22px line,
  // the page had no such banner, and a missing section needed a heading and something more.
  const figma = [
    band('Header', 0, 185, [['Up to 20% off Autumn Sale! Use code:', 760, 158]]),
    band('Rectangle 111', 185, 58, [['Up to 20% Off All Ottoman Beds - Limited Time Only', 692, 195]]),
    band('USPs', 243, 100, [['Free Next Day Delivery', 290, 273]]),
  ];
  figma[1].texts[0].fontSize = 22;
  const page = [sec('header', 0, 185, [pt('Up to 20% off Autumn Sale! Use code:', 760, 158)]), sec('usps', 185, 100, [pt('Free Next Day Delivery', 290, 215)])];
  assert.deepEqual(compareSections(page, figma, { frameHeight: 2000 }).missing.map((m) => m.heading), ['Up to 20% Off All Ottoman Beds - Limited Time Only']);
  // On bare canvas a lone large text is not a section of its own.
  const bare = [figma[0], { ...figma[1], drawn: false }, figma[2]];
  assert.deepEqual(compareSections(page, bare, { frameHeight: 2000 }).missing, []);
});

test('a drawn frame with two large texts is still one section', () => {
  // Only bare canvas is cut: a hero frame whose headline is two big layers is a section somebody drew.
  const hero = band('Hero', 0, 900, [['Up to 20% off', 100, 200], ['All Ottoman Beds', 100, 400], ['Shop now', 100, 600]]);
  hero.texts[0].fontSize = 60;
  hero.texts[1].fontSize = 60;
  assert.equal(canvasParts(hero).length, 1);
  assert.equal(canvasParts({ ...hero, drawn: false }).length, 2, 'the same on bare canvas is cut');
});

/* ---------------- Category page pairing ---------------- */

const typed = (t, left, top, family, size, weight = '400') => ({
  text: t,
  fontSize: size,
  style: { fontFamily: family, fontSize: size + 'px', fontWeight: weight, color: 'rgb(0, 0, 0)', lineHeight: 'normal' },
  rect: { left, top, width: 200, height: 28 },
  boxTop: top,
});
const fText = (chars, x, y, family, size, fontWeight = 400) => ({ chars, x, y, width: 200, fontFamily: family, fontSize: size, fontWeight, color: '#000000' });

test('a re-match does not reach above the section before it', () => {
  // Measured: the category title "Beds" took the header menu's "Beds", above the announcement bar's match.
  const figma = [
    { name: 'Header', y: 0, height: 140, gapAbove: 0, texts: [fText('Beds', 255, 30, 'Effra', 15), fText('Free UK Delivery', 900, 99, 'Effra', 16)] },
    { name: 'Body', y: 140, height: 3000, gapAbove: 0, texts: [fText('Ottoman Beds', 63, 347, 'Ogg', 52), fText('Falcon Divan Bed', 60, 1189, 'Ogg', 18)] },
    { name: 'Footer', y: 3140, height: 600, gapAbove: 0, texts: [fText('Beds', 1147, 3300, 'Effra', 15)] },
  ];
  const page = [
    sec('announcement', 78, 60, [typed('Free UK Delivery', 900, 96, 'Effra', 16)]),
    sec('title', 177, 211, [typed('Beds', 60, 311, 'Ogg', 52)]),
    sec('grid', 552, 2900, [typed('Falcon Divan Bed', 60, 1151, 'Ogg', 18)]),
  ];
  const title = compareSections(page, figma, { frameHeight: 3740 }).rows[1];
  assert.ok(!title.texts.some((t) => t.figmaText === 'Beds'), JSON.stringify(title.texts.map((t) => t.figmaText)));
  assert.deepEqual(title.flags, [], title.description);
});

test('placeholder product cards pair name with name and price with price, row after row', () => {
  // Measured: names drifted onto the price line 27px below them, reported as Ogg 18px bold against Effra 15px.
  const figmaTexts = [];
  const pageTexts = [];
  [0, 1, 2].forEach((row) => {
    for (const x of [60, 666]) {
      figmaTexts.push(fText('Falcon Divan Bed', x, 1189 + row * 764, 'Ogg', 18, 700), fText('From £000', x, 1216 + row * 764, 'Effra', 15));
      // The page's rows are a little further apart than the design's, so the drift grows by 24px a row.
      const top = 1151 + row * 788;
      pageTexts.push(typed(`Bed ${row}-${x}`, x === 666 ? 665 : 60, top, 'Ogg', 18, '700'), typed(`From £${row}${x}`, x === 666 ? 665 : 60, top + 27, 'Effra', 15));
    }
  });
  figmaTexts.push(fText('0% APR Finance Options', 1404, 1690, 'Ogg', 35));
  pageTexts.push(typed('0% APR Finance Options', 1436, 1607, 'Ogg', 35));
  const out = compareSections([sec('grid', 552, 2968, pageTexts)], [{ name: 'Grid', y: 552, height: 3000, gapAbove: 0, texts: figmaTexts }], { frameHeight: 3600 });
  const row = out.rows[0];
  assert.deepEqual(row.flags, [], row.description);
  for (const t of row.texts) assert.equal(t.text.startsWith('Bed '), t.figmaText === 'Falcon Divan Bed', `${t.text} -> ${t.figmaText}`);
});

test('a button paired only by position is not reported for growing with its longer label', () => {
  const figma = [
    band('A', 0, 900, [['Affordable luxury beds', 60, 1192]]),
  ];
  figma[0].texts.push({ chars: 'SHOP BEDS', x: 1500, y: 1752, width: 91, fontFamily: 'Effra', fontSize: 26, fontWeight: 400, color: '#000000', box: { left: 1480, top: 1740, width: 131, height: 38 } });
  const button = { ...pt('Shop ottoman beds', 1500, 1750), box: { left: 1480, top: 1738, width: 220, height: 38 } };
  const row = compareSections([sec('carousel', 1064, 934, [pt('Affordable luxury beds', 60, 1190), button])], figma, { frameHeight: 2000 }).rows[0];
  assert.ok(row.texts.some((t) => t.text === 'Shop ottoman beds'), 'still paired, and its type still compared');
  assert.deepEqual(row.flags, [], row.description);
});
