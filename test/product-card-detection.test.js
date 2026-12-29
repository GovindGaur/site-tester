// Product cards whose class a build tool has hashed are still product cards.
//
// The shop tests find a product to add to the cart by its card's class. A
// Next.js front end on CSS modules renders `ProductCard_card__SYf4d`, which no
// fixed selector matches, so a live shop — fourteen cards on its
// homepage — reported "No product page detected", and checkout and payment were
// skipped behind it.

import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { PRODUCT_CARD_SELECTORS, PRODUCT_CARD_CONTAINERS } from '../lib/tester.js';

let browserUsable = null;
async function browserAvailable() {
  if (browserUsable === null) {
    try {
      const b = await chromium.launch({ headless: true });
      await b.close();
      browserUsable = true;
    } catch {
      browserUsable = false;
    }
  }
  return browserUsable;
}

// What the shop tests do with the lists: the first selector that matches wins.
const firstMatch = (page, selectors, read) =>
  page.evaluate(
    ([sels, read]) => {
      for (const sel of sels) {
        const els = [...document.querySelectorAll(sel)];
        if (els.length) return read === 'count' ? els.length : els.map((a) => a.getAttribute('href'));
      }
      return read === 'count' ? 0 : [];
    },
    [selectors, read]
  );

const card = (slug) =>
  `<a href="/beds/${slug}#/26-bed_size-single" class="ProductCard_card__SYf4d ">` +
  `<span class="ProductCard_media__PraYg"><img class="ProductCard_image__u4iaO" alt=""></span>` +
  `<span class="ProductCard_name__x1">${slug}</span></a>`;

test('a CSS-module product card that is itself the link is found', async (t) => {
  if (!(await browserAvailable())) return t.skip('no Chromium available');
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(
      `<div class="Home_productTabs__GlMij">${card('aspen')}${card('chelsea')}${card('marlow')}</div>`
    );
    assert.deepEqual(await firstMatch(page, PRODUCT_CARD_SELECTORS, 'hrefs'), [
      '/beds/aspen#/26-bed_size-single',
      '/beds/chelsea#/26-bed_size-single',
      '/beds/marlow#/26-bed_size-single',
    ]);
    // The card's own media, image and name elements carry the prefix too; they are not more cards.
    assert.equal(await firstMatch(page, PRODUCT_CARD_CONTAINERS, 'count'), 3);
  } finally {
    await browser.close();
  }
});

test('a hashed card that wraps its link is found too', async (t) => {
  if (!(await browserAvailable())) return t.skip('no Chromium available');
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(
      `<div class="productCard_root__a1"><a href="/p/1">One</a></div><div class="productCard_root__a1"><a href="/p/2">Two</a></div>`
    );
    assert.deepEqual(await firstMatch(page, PRODUCT_CARD_SELECTORS, 'hrefs'), ['/p/1', '/p/2']);
    assert.equal(await firstMatch(page, PRODUCT_CARD_CONTAINERS, 'count'), 2);
  } finally {
    await browser.close();
  }
});
