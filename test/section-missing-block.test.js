// A block inside a design section that the page does not have.
//
// Measured on hf4you's product design: the buying panel holds an "Add-on service"
// box — "Remove & recycle", a line of copy and "+£75". The page had no add-on of
// any kind, and the panel matched on its title and options, so the report said
// nothing: a missing section was found by its heading, and a missing block inside
// a section that was there was not looked for.
import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { compareSections, missingDesignBlocks } from '../lib/sections.js';
import { missingFindings, missingSectionShot } from '../lib/designdoc.js';

const STYLE = { fontFamily: '"Lexend Deca", sans-serif', fontSize: '17px', fontWeight: '700', color: 'rgb(66, 12, 48)', lineHeight: 'normal' };
const pt = (text, left, top) => ({ text, fontSize: 17, style: STYLE, rect: { left, top, width: 200, height: 20 }, boxTop: top });
const ft = (chars, x, y, box = null, fontSize = 17) => ({ chars, x, y, width: 200, fontFamily: 'Lexend Deca', fontSize, fontWeight: 700, color: '#420c30', box });

// The panel as the design draws it, the add-on box at y 1041.
const ADDON = { left: 1335, top: 1041, width: 525, height: 102 };
const panel = (extra = []) => [
  {
    name: 'Buying panel',
    y: 180,
    height: 1400,
    width: 1920,
    gapAbove: 0,
    texts: [
      ft('Ottoman Storage Side Lift Divan Bed Base', 1335, 227, null, 30),
      ft('Add to Basket - £259.99', 1497, 806),
      ft('Add-on service', 1335, 1008),
      ft('Remove & recycle', 1398, 1066, ADDON, 13),
      ft('Lorem ipsum dolor sit amet, consectetur', 1398, 1086, ADDON, 13),
      ft('+£75', 1762, 1085, ADDON, 13),
      ft('5 Year Guarantee', 1472, 1366, { left: 1335, top: 1333, width: 525, height: 136 }, 22),
      ...extra,
    ],
  },
];
const page = (texts) => [{ label: 'div — product', top: 180, left: 0, height: 1300, width: 1920, gapAbove: 0, texts }];
const PAGE = [pt('Ottoman Storage Side Lift Divan Bed Base', 1335, 227), pt('Add to Basket - £259.99', 1497, 664), pt('5 Year Guarantee', 1472, 1049)];

test('a block the page does not have is reported, in the section it belongs to', () => {
  const out = compareSections(page(PAGE), panel(), { frameHeight: 7000 });
  const blocks = out.missing.filter((m) => m.kind === 'block');
  assert.deepEqual(blocks.map((m) => m.heading), ['Add-on service']);
  assert.equal(blocks[0].within, 0);
  // Its picture is the block, heading included, not the frame's whole width.
  assert.ok(blocks[0].y <= 1008 && blocks[0].y + blocks[0].height >= 1143, JSON.stringify(blocks[0]));
  assert.ok(blocks[0].left <= 1335 && blocks[0].width < 700, JSON.stringify(blocks[0]));

  const [f] = missingFindings({ sections: { rows: out.rows, missing: blocks } });
  assert.equal(f.text, 'The design has a “Add-on service” block in the “product” section that is not on the page.');
});

test('a block that is on the page, by its words or worded differently in its place, is not', () => {
  const worded = compareSections(page([...PAGE, pt('Remove & recycle', 1398, 924)]), panel(), { frameHeight: 7000 });
  assert.deepEqual(worded.missing, [], 'matched by its words');
  // "Recycle your old bed" is not the design's wording, but it stands where the add-on is drawn — on a page that has it,
  // so what follows is not pulled up by its absence.
  const withAddon = [PAGE[0], PAGE[1], pt('5 Year Guarantee', 1472, 1366 - 142)];
  const reworded = compareSections(page([...withAddon, pt('Recycle your old bed', 1398, 1066 - 142)]), panel(), { frameHeight: 7000 });
  assert.deepEqual(reworded.missing, [], 'present, worded differently');
});

test('a card in a set of same-size cards is different data, not a missing block', () => {
  // Two review cards in the design, the page showing others: fewer cards is not a missing block.
  const card = (x) => ({ left: x, top: 1500, width: 330, height: 140 });
  const figma = panel([ft('Lorem ipsum dolor sit', 60, 1520, card(40), 13), ft('John Doe', 60, 1600, card(40), 13), ft('Lorem ipsum dolor sit', 400, 1520, card(380), 13), ft('Jane Doe', 400, 1600, card(380), 13)]);
  const out = compareSections(page([...PAGE, pt('Remove & recycle', 1398, 924)]), figma, { frameHeight: 7000 });
  assert.deepEqual(out.missing, []);
});

test('a text above a box but not lined up with it is not that box’s heading', () => {
  // hf4you's header: "Order direct: 01274 850720" sits over the right half of the search box, whose only text is its
  // placeholder. Taken for its title, the two read as a block the page did not have.
  const search = { left: 1333, top: 67, width: 395, height: 54 };
  const header = [{ name: 'Header', y: 0, height: 147, width: 1920, gapAbove: 0, texts: [ft('Mattress Finder', 1535, 21, null, 13), ft('Order direct: 01274 850720', 1683, 21, null, 13), ft('Search...', 1390, 86, search)] }];
  const out = missingDesignBlocks([{ label: 'header', top: 0, height: 147, texts: [pt('Mattress Finder', 1507, 19)] }], header, [[{ page: pt('Mattress Finder', 1507, 19), figma: { ...header[0].texts[0], _si: 0 } }]]);
  assert.deepEqual(out, []);
});

test('the picture of a missing block is cut to the block', async () => {
  // A 1920×400 render, the block drawn at 1325–1870 across.
  const png = await sharp({ create: { width: 1920, height: 400, channels: 3, background: '#ffffff' } }).png().toBuffer();
  const visual = { figmaPng: png.toString('base64'), frameWidth: 1920, sections: { missing: [{ kind: 'block', y: 100, height: 155, left: 1325, width: 545 }] } };
  const shot = await missingSectionShot(visual, 0);
  const meta = await sharp(shot).metadata();
  assert.deepEqual([meta.width, meta.height], [545, 155]);
});
