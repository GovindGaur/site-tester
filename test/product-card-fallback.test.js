// Product pages on a shop whose cards match no known theme's selectors.
//
// Measured on hf4you: its cards are `<article class="sdpb-card">` with the name
// in `a.sdpb-card__name`, and not one of PRODUCT_CARD_SELECTORS matched, on the
// homepage or a category. "Product page + Add to cart" read "No product page
// detected", and checkout and payment were skipped behind it for want of a
// basket — on a shop with a hundred products and a working Add to Basket. Run
// against the live site after this change, all three passed: added to the
// basket, checkout at /order, PayPal and Klarna on it.
//
// productCardFallback finds a card by what it holds: a same-site link and a
// price, repeated, with few links and little text — not by what it is called.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { productCardFallback, PRODUCT_CARD_SELECTORS } from '../lib/tester.js';

// hf4you's card, trimmed: image link, name link in the heading, a price with a nested "from", a "More Sizes" link.
const card = (slug, price) => `
  <article class="sdpb-card sdpb:group/card sdpb:relative">
    <a class="sdpb-card__media" href="/${slug}?size=2ft-6"><img alt="" src="data:,"></a>
    <div class="sdpb-card__body">
      <h2 class="sdpb-card__heading"><a class="sdpb-card__name" href="/${slug}?size=2ft-6">${slug.replace(/-/g, ' ')}</a></h2>
      <span class="sdpb-card__now"><span class="sdpb-card__from">from</span>£${price}</span>
      <a class="sdpb-card__sizes" href="/size-guide">More Sizes</a>
    </div>
  </article>`;

const PAGE = `<!doctype html><html><head><meta charset="utf-8"></head><body>
  <header><nav><ul class="sdpb-menu">
    <li class="sdpb-menu__item"><a href="/beds">Beds</a></li>
    <li class="sdpb-menu__item"><a href="/clearance">Clearance — up to £100 off</a></li>
  </ul></nav></header>
  <div class="sdpb-promo"><a href="/sale">Sale: everything from £99</a></div>
  <div class="sdpb-listing__products">${card('divine-ortho-candy-divan-bed', '143.99')}${card('teddy-luxe-divan-bed-set', '161.99')}${card('maldives-orthopaedic-divan-bed', '162.00')}</div>
  <footer><ul><li class="footer-item"><a href="/delivery">Delivery from £0</a></li></ul></footer>
</body></html>`;

let browser = null;
test.after(async () => {
  if (browser) await browser.close().catch(() => {});
});
async function evaluateOn(html) {
  if (!browser) browser = await chromium.launch();
  const page = await browser.newPage();
  try {
    // A real origin, so "same-site" means something: served from a route, not a data: URL.
    await page.route('https://shop.test/**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: html }));
    await page.goto('https://shop.test/divans');
    return {
      known: await page.evaluate((sels) => sels.some((s) => document.querySelector(s)), PRODUCT_CARD_SELECTORS),
      found: await page.evaluate(productCardFallback),
    };
  } finally {
    await page.close();
  }
}

async function available(t) {
  try {
    if (!browser) browser = await chromium.launch();
    return true;
  } catch {
    t.skip('no Chromium available');
    return false;
  }
}

test('cards no known selector matches are found by their link and price', async (t) => {
  if (!(await available(t))) return;
  const { known, found } = await evaluateOn(PAGE);
  assert.equal(known, false, 'the fixture is the case the known selectors miss');
  assert.deepEqual(found, [
    'https://shop.test/divine-ortho-candy-divan-bed?size=2ft-6',
    'https://shop.test/teddy-luxe-divan-bed-set?size=2ft-6',
    'https://shop.test/maldives-orthopaedic-divan-bed?size=2ft-6',
  ], 'the name link of each card — not "More Sizes", the menu, the promo or the footer');
});

test('one priced block on a page is a banner, not a product grid', async (t) => {
  if (!(await available(t))) return;
  const one = PAGE.replace(/<div class="sdpb-listing__products">[\s\S]*?<\/div>\n  <footer>/, '<footer>');
  assert.deepEqual((await evaluateOn(one)).found, []);
});
