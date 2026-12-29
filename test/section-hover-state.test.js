// A design drawn in its hover state, against a page seen at rest.
//
// Measured on hf4you: Figma draws the first "Shop by Bed Size" card plum with
// white text — how it looks under the pointer — while the page was read at rest,
// plum on cream. "Small Single" was reported as "#420c30 where the design has
// #ffffff", the exact colour it turns on hover, and the run said ISSUES FOUND
// about a page built as drawn.
//
// The comparison now asks the page what a failing text turns on hover, and a
// text whose hover colour is the design's is not a finding.
import test from 'node:test';
import assert from 'node:assert/strict';
import { compareSections, extractPageSections } from '../lib/sections.js';
import { addHoverColours } from '../lib/figmacompare.js';
import { getBrowser } from '../lib/screenshot.js';

const STYLE = { fontFamily: '"Lexend Deca", sans-serif', fontSize: '22px', fontWeight: '500', lineHeight: '30px' };
const rgb = (hex) => ({ r: parseInt(hex.slice(1, 3), 16) / 255, g: parseInt(hex.slice(3, 5), 16) / 255, b: parseInt(hex.slice(5, 7), 16) / 255 });

const pageText = (text, color, hoverColour) => ({
  text,
  fontSize: 22,
  style: { ...STYLE, color },
  rect: { left: 428, top: 1584, width: 134, height: 28 },
  box: null,
  ...(hoverColour ? { hoverColour } : {}),
});
// As parseFigmaSections hands it over: the colour already #rrggbb.
const figmaText = (chars, hex) => ({ chars, fontFamily: 'Lexend Deca', fontSize: 22, fontWeight: 500, color: hex, x: 428, y: 0 });

const compare = (pt, ft) =>
  compareSections(
    [{ label: 'section — Shop by Bed Size', top: 0, left: 0, height: 377, width: 1920, gapAbove: 0, heading: pt.style, headingText: pt.text, headingRect: pt.rect, texts: [pt] }],
    [{ name: 'Bed sizes', height: 377, gapAbove: 0, texts: [ft] }],
    { frameHeight: 1000 }
  ).rows[0];

test('a text whose hover colour is the design colour is not a finding', () => {
  const row = compare(pageText('Small Single', 'rgb(66, 12, 48)', 'rgb(255, 255, 255)'), figmaText('Small Single', '#ffffff'));
  assert.deepEqual(row.flags, [], row.description);
});

test('a text wrong at rest and on hover is still reported', () => {
  const noHover = compare(pageText('Small Single', 'rgb(66, 12, 48)'), figmaText('Small Single', '#ffffff'));
  assert.deepEqual(noHover.flags, ['colour'], 'no hover style: as before');
  const wrongHover = compare(pageText('Small Single', 'rgb(66, 12, 48)', 'rgb(216, 19, 52)'), figmaText('Small Single', '#ffffff'));
  assert.deepEqual(wrongHover.flags, ['colour'], 'a hover colour that is not the design’s excuses nothing');
});

test('a text right at rest is not judged by its hover colour', () => {
  const row = compare(pageText('Single', 'rgb(66, 12, 48)', 'rgb(255, 255, 255)'), figmaText('Single', '#420c30'));
  assert.deepEqual(row.flags, [], row.description);
});

test('only the texts that fail are looked at again, and given what they turn', async () => {
  const fail = { ...pageText('Small Single', 'rgb(66, 12, 48)'), ref: 7 };
  const pass = { ...pageText('Single', 'rgb(66, 12, 48)'), ref: 8, rect: { left: 700, top: 1584, width: 60, height: 28 } };
  const secs = [{ label: 'section — Shop by Bed Size', top: 0, left: 0, height: 377, width: 1920, gapAbove: 0, heading: fail.style, headingText: fail.text, headingRect: fail.rect, texts: [fail, pass] }];
  const textNode = (chars, x, hex) => ({
    type: 'TEXT',
    name: chars,
    characters: chars,
    absoluteBoundingBox: { x, y: 1584, width: 134, height: 28 },
    style: { fontFamily: 'Lexend Deca', fontSize: 22, fontWeight: 500 },
    fills: [{ type: 'SOLID', color: { ...rgb(hex), a: 1 } }],
  });
  const doc = {
    type: 'FRAME',
    name: 'Homepage',
    absoluteBoundingBox: { x: 0, y: 0, width: 1920, height: 2000 },
    children: [textNode('Small Single', 428, '#ffffff'), textNode('Single', 700, '#420c30')],
  };
  const asked = [];
  await addHoverColours(secs, Promise.resolve(doc), async (refs) => {
    asked.push(...refs);
    return { 7: 'rgb(255, 255, 255)' };
  });
  assert.deepEqual(asked, [7]);
  assert.equal(fail.hoverColour, 'rgb(255, 255, 255)');
  assert.equal(pass.hoverColour, undefined);
});

/* ---------------- The page side, in a real browser ---------------- */

// How the hf4you card is built: a Tailwind 4 group-hover, inside @media (hover: hover), with a colour transition.
const FIXTURE = `<!doctype html><html><head><meta charset="utf-8"><style>
  body { margin: 0; font-family: sans-serif }
  section { height: 400px; padding: 60px }
  .card { display: block; width: 276px; padding: 20px; background: #f3f3ed; color: #420c30; transition: color .3s, background-color .3s }
  .card .title { display: block; font-size: 22px; transition: color .3s }
  .card .sub { display: block; font-size: 19px; color: #93828d }
  @media (hover: hover) {
    .card:hover { background: #420c30 }
    .card:hover .title { color: #fff }
  }
  .card .sub:hover { color: #d0c5cc }
  .plain { font-size: 30px; color: #420c30 }
</style></head><body>
  <section>
    <p class="plain">Shop by Bed Size</p>
    <a class="card" href="#"><span class="title">Small Single</span><span class="sub">2ft 6</span></a>
  </section>
</body></html>`;

let browserOpened = false;
test.after(async () => {
  if (browserOpened) await (await getBrowser()).close().catch(() => {});
});

test('the page says what a text turns on hover, without a pointer', async (t) => {
  try {
    await getBrowser();
    browserOpened = true;
  } catch {
    return t.skip('no Playwright browser installed');
  }
  let colours = null;
  let shotTaken = false;
  await extractPageSections('data:text/html;charset=utf-8,' + encodeURIComponent(FIXTURE), 1200, {
    probe: async (secs, hoverColours) => {
      shotTaken = true;
      const texts = secs.flatMap((s) => s.texts);
      const ref = (s) => texts.find((x) => x.text === s).ref;
      colours = await hoverColours([ref('Small Single'), ref('2ft 6'), ref('Shop by Bed Size')]);
      colours = Object.fromEntries(Object.entries(colours).map(([k, v]) => [texts.find((x) => String(x.ref) === k).text, v]));
    },
  });
  assert.ok(shotTaken);
  assert.equal(colours['Small Single'], 'rgb(255, 255, 255)', 'a group hover inside @media (hover: hover), read past its transition');
  assert.equal(colours['2ft 6'], 'rgb(208, 197, 204)', 'a hover on the text itself');
  assert.equal(colours['Shop by Bed Size'], undefined, 'a text with no hover style is left out');
});
