// Text a visitor cannot see, on either side, is not compared.
//
// Measured on hf4you: the Bestsellers carousel lays its fifth card out at
// x=1890 on a 1920px page, so its price started at x=1918 with 2px of it on
// screen. The page walk dropped a text only once it *started* past the edge, so
// the price was kept, paired by position with the "from" label of the design's
// own fifth card — which sits at x=1920, wholly outside the frame — and reported
// as "25px where the design has 13px" and "700 where the design has 500".
//
// Both sides now keep a text only when at least half its width is showing: the
// page inside the viewport and every ancestor that clips overflow, the design
// inside the frame and every frame that clips its content.
import test from 'node:test';
import assert from 'node:assert/strict';
import { extractPageSections, parseFigmaSections } from '../lib/sections.js';
import { getBrowser } from '../lib/screenshot.js';

/* ---------------- The Figma side ---------------- */

const node = (type, name, x, y, width, height, extra = {}) => ({ type, name, absoluteBoundingBox: { x, y, width, height }, ...extra });
const text = (chars, x, width = 31) =>
  node('TEXT', chars, x, 2650, width, 15, {
    characters: chars,
    style: { fontFamily: 'Lexend Deca', fontSize: 13, fontWeight: 500 },
    fills: [{ type: 'SOLID', color: { r: 0.26, g: 0.05, b: 0.19, a: 1 } }],
  });
const charsOf = (doc) => parseFigmaSections(doc).sections.flatMap((s) => s.texts.map((t) => `${t.chars}@${t.x}`));

test('a design text past the frame edge is not a text of the design', () => {
  const doc = node('FRAME', 'Homepage', 0, 0, 1920, 7974, {
    clipsContent: true,
    children: [
      node('GROUP', 'Bestsellers', 0, 2100, 1920, 999, {
        children: [text('from', 1462), text('from', 1920), text('Half shown', 1880, 60), text('Mostly gone', 1900, 100)],
      }),
    ],
  });
  const got = charsOf(doc);
  assert.ok(got.includes('from@1462'), got.join(', '));
  assert.ok(!got.includes('from@1920'), 'the fifth card, wholly outside the frame');
  assert.ok(got.includes('Half shown@1880'), 'two thirds inside is shown');
  assert.ok(!got.includes('Mostly gone@1900'), got.join(', '));
});

test('a design text outside a clipping frame inside the page is dropped too', () => {
  const doc = node('FRAME', 'Homepage', 0, 0, 1920, 4000, {
    children: [
      node('FRAME', 'Carousel', 60, 2100, 1200, 600, {
        clipsContent: true,
        children: [text('Card one', 100, 80), text('Card past the window', 1300, 80)],
      }),
      // Not clipping: what spills out of it is still on the frame.
      node('FRAME', 'Loose', 60, 2700, 600, 300, { children: [text('Spills over', 700, 80)] }),
    ],
  });
  const got = charsOf(doc);
  assert.ok(got.includes('Card one@100'), got.join(', '));
  assert.ok(!got.includes('Card past the window@1300'), got.join(', '));
  assert.ok(got.includes('Spills over@700'), got.join(', '));
});

test('a design with no frame box keeps every text', () => {
  // Nothing says where the edges are, so nothing is cut.
  const doc = { type: 'FRAME', name: 'Page', children: [node('GROUP', 'A', 0, 0, 500, 300, { children: [text('Anywhere', 4000, 80)] })] };
  assert.ok(charsOf(doc).includes('Anywhere@4000'));
});

/* ---------------- The page side, in a real browser ---------------- */

const WIDTH = 1200;
// A carousel track wider than its window: the third card starts 10px before the
// viewport edge, the way hf4you's fifth card started 2px before it.
const FIXTURE = `<!doctype html><html><head><meta charset="utf-8"><style>
  body { margin: 0; font-family: sans-serif }
  section { height: 600px; position: relative }
  .edge { position: absolute; top: 100px; left: 0; width: 1500px; display: flex }
  .edge div { width: 400px; flex: none; font-size: 20px }
  .edge .last { margin-left: 790px }
  .window { position: absolute; top: 300px; left: 100px; width: 600px; overflow: hidden }
  .track { display: flex; width: 1800px }
  .track div { width: 300px; flex: none; font-size: 20px }
</style></head><body>
  <section>
    <h2>Bestsellers</h2>
    <div class="edge"><div>Card one</div><div class="last">from £286.19</div></div>
    <div class="window"><div class="track"><div>Inside the window</div><div>Also inside</div><div>Past the window</div></div></div>
    <details style="position: absolute; top: 400px; left: 100px; width: 500px"><summary><span>Size Guide</span></summary><p>Read our bed size guide</p></details>
    <details open style="position: absolute; top: 500px; left: 100px; width: 500px"><summary><span>Product Details</span></summary><p>Quilted ortho memory foam</p></details>
  </section>
</body></html>`;

let browserOpened = false;
test.after(async () => {
  if (browserOpened) await (await getBrowser()).close().catch(() => {});
});

test('a page text mostly past the viewport or a clipping box is not a text of the section', async (t) => {
  try {
    await getBrowser();
    browserOpened = true;
  } catch {
    return t.skip('no Playwright browser installed');
  }
  const { sections } = await extractPageSections('data:text/html;charset=utf-8,' + encodeURIComponent(FIXTURE), WIDTH);
  const texts = sections.flatMap((s) => s.texts.map((x) => x.text));
  assert.ok(texts.includes('Card one'), texts.join(', '));
  assert.ok(!texts.includes('from £286.19'), 'starts 10px before the edge, nearly all of it off screen');
  assert.ok(texts.includes('Inside the window'), texts.join(', '));
  assert.ok(texts.includes('Also inside'), texts.join(', '));
  assert.ok(!texts.includes('Past the window'), 'inside the viewport, outside the box that clips it');
});

test('text cut off below a "read more" box is not a text of the section; a clamped title is', async (t) => {
  // Measured on hf4you's category page: the description is a box cut to two lines, its remaining paragraphs laid out
  // beneath it and drawn nowhere. One was paired with the design's badge and reported as "16px where the design has 13px"
  // and "300 where the design has 700". A product title clamped to two of its three lines is still mostly shown.
  try {
    await getBrowser();
    browserOpened = true;
  } catch {
    return t.skip('no Playwright browser installed');
  }
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
    body { margin: 0; font-family: sans-serif } section { padding: 60px; height: 600px }
    .desc { overflow: hidden; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; width: 900px; font: 300 16px/24px sans-serif }
    .desc h2, .desc p { display: inline; font: inherit; margin: 0 }
    .title { overflow: hidden; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; width: 220px; font: 500 18px/24px sans-serif; margin-top: 40px }
  </style></head><body><section>
    <h1>Divan Beds</h1>
    <div class="desc"><div>
      <h2>Divan Beds in All UK Sizes</h2> <p>Our range includes divan beds in standard UK sizes, making it easy to find an option that fits your bedroom layout and every budget we could think of.</p>
      <h2>Simple and Practical Bed Base</h2> <p>Divan beds are designed to provide a supportive base with a simple design, and this sentence runs on long enough to need lines of its own.</p>
      <h2>Divan Beds with Storage Options</h2> <p>Many divan beds include built-in storage drawers, which is the whole point of buying one for a small room.</p>
    </div></div>
    <p class="title">Hf4you Black Quilted Ortho Memory Foam Divan Bed With Matching Headboard</p>
  </section></body></html>`;
  const { sections } = await extractPageSections('data:text/html;charset=utf-8,' + encodeURIComponent(html), WIDTH);
  const texts = sections.flatMap((s) => s.texts.map((x) => x.text));
  assert.ok(texts.includes('Divan Beds in All UK Sizes'), texts.join(' | '));
  assert.ok(!texts.includes('Divan Beds with Storage Options'), 'wholly below the two lines shown');
  assert.ok(!texts.some((x) => x.startsWith('Many divan beds')), texts.join(' | '));
  assert.ok(texts.some((x) => x.startsWith('Hf4you Black Quilted')), 'two of three lines shown is shown');
});

test('a product grid keeps its small labels, not only its names and prices', async (t) => {
  // Measured on hf4you's category page: with 24 texts kept per section, largest first, a grid of twelve cards lost every
  // label below its names and prices — "More Sizes", "Save £16.00", the badges — and 7 of 45 texts were compared.
  try {
    await getBrowser();
    browserOpened = true;
  } catch {
    return t.skip('no Playwright browser installed');
  }
  const card = (i) => `<div class="c"><p class="n">Divan bed number ${i}</p><p class="p">£1${i}.99</p><p class="s">More Sizes ${i}</p></div>`;
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
    body { margin: 0; font-family: sans-serif } section { display: grid; grid-template-columns: repeat(3, 1fr); gap: 20px; padding: 40px }
    .n { font-size: 18px } .p { font-size: 26px } .s { font-size: 13px }
  </style></head><body><section>${Array.from({ length: 12 }, (_, i) => card(i + 1)).join('')}</section></body></html>`;
  const { sections } = await extractPageSections('data:text/html;charset=utf-8,' + encodeURIComponent(html), WIDTH);
  const texts = sections.flatMap((s) => s.texts.map((x) => x.text));
  assert.equal(texts.filter((x) => x.startsWith('More Sizes')).length, 12, texts.join(', '));
});

test('the inside of a closed accordion is not a text of the section, its summary is', async (t) => {
  // Measured on hf4you: "Read our bed size guide", in the closed Size Guide accordion, has a box and a place on the page
  // and is drawn nowhere. It was paired with the design's "Delivery & Returns" and reported as the wrong weight.
  try {
    await getBrowser();
    browserOpened = true;
  } catch {
    return t.skip('no Playwright browser installed');
  }
  const { sections } = await extractPageSections('data:text/html;charset=utf-8,' + encodeURIComponent(FIXTURE), WIDTH);
  const texts = sections.flatMap((s) => s.texts.map((x) => x.text));
  assert.ok(texts.includes('Size Guide'), texts.join(', '));
  assert.ok(!texts.includes('Read our bed size guide'), texts.join(', '));
  assert.ok(texts.includes('Quilted ortho memory foam'), 'an open one shows its content');
});
