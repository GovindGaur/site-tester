// A page text set in two sizes is not paired with the design by where it sits.
//
// Measured on hf4you's category page: every card's price is
//
//   <span 26px bold><span 13px>from</span>£143.99</span>
//
// The outer span writes "£143.99" itself, so it is a text of the section, and its
// textContent and glyphs both start at the small "from". With no design text of
// the same words it was paired by position with the design's "from" label, and
// every card read "26px where the design has 13px" and "700 where the design has
// 500". The design draws the label and the price as two layers, and a Figma layer
// that mixes styles is already not judged on type; the page side now says the
// same of itself.
import test from 'node:test';
import assert from 'node:assert/strict';
import { compareSections, extractPageSections } from '../lib/sections.js';
import { getBrowser } from '../lib/screenshot.js';

const style = (size, weight) => ({ fontFamily: '"Lexend Deca", sans-serif', fontSize: `${size}px`, fontWeight: String(weight), color: 'rgb(66, 12, 48)', lineHeight: 'normal' });
const pt = (text, left, top, size, weight, extra = {}) => ({ text, fontSize: size, style: style(size, weight), rect: { left, top, width: 120, height: size }, boxTop: top, ...extra });
const ft = (chars, x, y, size, weight) => ({ chars, x, y, width: 120, fontFamily: 'Lexend Deca', fontSize: size, fontWeight: weight, color: '#420c30' });

const compare = (pageTexts) =>
  compareSections(
    [{ label: 'div — products', top: 1000, left: 0, height: 900, width: 1920, gapAbove: 0, texts: pageTexts }],
    [{ name: 'Products', y: 1000, height: 900, width: 1920, gapAbove: 0, texts: [ft('Divan Beds', 60, 1000, 48, 400), ft('California Winged Bedframe', 94, 1088, 18, 500), ft('from', 94, 1150, 13, 500)] }],
    { frameHeight: 3000 }
  ).rows[0];

test('a price with its "from" label inside it is not paired with the label by position', () => {
  const row = compare([
    pt('Divan Beds', 60, 1000, 48, 400),
    pt('Casablanca Dreams Plush Velvet', 94, 1088, 18, 500),
    pt('from £143.99', 94, 1147, 26, 700, { mixed: true }),
  ]);
  assert.deepEqual(row.flags, [], row.description);
  assert.ok(!row.texts.some((t) => t.text === 'from £143.99'), 'not compared at all');
  assert.ok(row.texts.some((t) => t.text === 'Casablanca Dreams Plush Velvet'), 'its neighbour is still paired by position');
});

test('the same text in one size is paired as before', () => {
  const row = compare([pt('Divan Beds', 60, 1000, 48, 400), pt('Casablanca Dreams Plush Velvet', 94, 1088, 18, 500), pt('from £143.99', 94, 1147, 26, 700)]);
  assert.ok(row.texts.some((t) => t.text === 'from £143.99'), 'the guard is the mixed flag, nothing else');
});

/* ---------------- The page side, in a real browser ---------------- */

const FIXTURE = `<!doctype html><html><head><meta charset="utf-8"><style>
  body { margin: 0; font-family: sans-serif }
  section { height: 500px; padding: 60px }
  .now { font-size: 26px; font-weight: 700 } .from { font-size: 13px; font-weight: 500 }
  h2 { font-size: 40px } h2 em { font-style: normal }
</style></head><body>
  <section>
    <h2>Up to <em>20%</em> off</h2>
    <p><span class="now"><span class="from">from</span> £143.99</span></p>
  </section>
</body></html>`;

let browserOpened = false;
test.after(async () => {
  if (browserOpened) await (await getBrowser()).close().catch(() => {});
});

test('the page walk marks a text that contains text in another size', async (t) => {
  try {
    await getBrowser();
    browserOpened = true;
  } catch {
    return t.skip('no Playwright browser installed');
  }
  const { sections } = await extractPageSections('data:text/html;charset=utf-8,' + encodeURIComponent(FIXTURE), 1200);
  const texts = sections.flatMap((s) => s.texts);
  const of = (s) => texts.find((x) => x.text === s);
  assert.ok(of('from £143.99'), texts.map((x) => x.text).join(' | '));
  assert.equal(of('from £143.99').mixed, true);
  assert.equal(of('from').mixed, undefined, 'the label itself is one size');
  assert.equal(of('Up to 20% off').mixed, undefined, 'an emphasis at the same size is one text, not two');
});
