// What the page walk reads as sections and texts. Needs a real browser, and skips without one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { extractPageSections } from '../lib/sections.js';
import { getBrowser } from '../lib/screenshot.js';

const WIDTH = 1200;

// Measured on a live site: the announcement bar is a sibling of <header>, and the hero fades between slides.
const FIXTURE = `<!doctype html><html><head><meta charset="utf-8"><style>
  body { margin: 0; font-family: sans-serif }
  p { margin: 0 }
  header { height: 78px }
  .announcement { height: 60px; background: #000; color: #fff }
  .hero { position: relative; height: 700px; overflow: hidden }
  .slide { position: absolute; top: 200px; left: 100px; font-size: 60px }
  .track { position: absolute; top: 400px; left: 0; display: flex; width: 3600px }
  .card { width: 600px; font-size: 18px }
  section { height: 600px }
</style></head><body>
  <header><span>Search</span></header>
  <div class="announcement"><p>Free UK Delivery</p></div>
  <div class="hero">
    <div class="slide" style="opacity: 1">Up to 20% off</div>
    <div class="slide" style="opacity: 0">Crafted in Britain</div>
    <div class="track"><div class="card">Card one</div><div class="card">Card two</div><div class="card">Card off screen</div></div>
  </div>
  <section><h2>Free Samples</h2></section>
</body></html>`;

let browserUsable = null;
async function browserAvailable() {
  if (browserUsable === null) {
    try {
      await getBrowser();
      browserUsable = true;
    } catch {
      browserUsable = false;
    }
  }
  return browserUsable;
}

test('a full-width strip no selector names is still a section', async (t) => {
  if (!(await browserAvailable())) return t.skip('no Playwright browser installed');
  const { sections } = await extractPageSections('data:text/html;charset=utf-8,' + encodeURIComponent(FIXTURE), WIDTH);
  const strip = sections.find((s) => s.texts.some((x) => x.text === 'Free UK Delivery'));
  assert.ok(strip, sections.map((s) => s.label).join(', '));
  assert.equal(strip.top, 78);
  assert.equal(strip.height, 60);
});

test('a faded-out slide and an off-screen card are not texts of the section', async (t) => {
  if (!(await browserAvailable())) return t.skip('no Playwright browser installed');
  const { sections } = await extractPageSections('data:text/html;charset=utf-8,' + encodeURIComponent(FIXTURE), WIDTH);
  const texts = sections.flatMap((s) => s.texts.map((x) => x.text));
  assert.ok(texts.includes('Up to 20% off'));
  assert.ok(texts.includes('Card two'));
  assert.ok(!texts.includes('Crafted in Britain'), texts.join(', '));
  assert.ok(!texts.includes('Card off screen'), texts.join(', '));
});

test.after(async () => {
  if (browserUsable) await (await getBrowser()).close().catch(() => {});
});

test('a tall block is kept whole when splitting it would drop a column of text beside the part kept', async (t) => {
  if (!(await browserAvailable())) return t.skip('no Playwright browser installed');
  // Measured on a product page: the gallery was kept and the product details column beside it was dropped.
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
    body { margin: 0; font-family: sans-serif } p { margin: 0 }
    .main { display: flex } .gallery { width: 75%; height: 2400px } .details { width: 25% }
  </style></head><body><main><div class="main"><div class="gallery"></div><div class="details"><h1>Kingsley Bed</h1><p>From £319.20</p></div></div></main></body></html>`;
  const { sections } = await extractPageSections('data:text/html;charset=utf-8,' + encodeURIComponent(html), WIDTH);
  const texts = sections.flatMap((s) => s.texts.map((x) => x.text));
  assert.ok(texts.includes('Kingsley Bed'), texts.join(', '));
  assert.ok(texts.includes('From £319.20'), texts.join(', '));
});
