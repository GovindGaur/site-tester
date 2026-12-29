// The add-to-cart test once reported "no Add-to-cart button found" on shops that
// plainly had one. Playwright's `.first()` is the first match in *DOM order*, and
// PrestaShop themes routinely keep the platform's stock button in the markup with
// `display:none` and render their own next to it. Checking only `.first()` found
// the hidden one, threw the whole selector away, and skipped a working shop.
//
// These pin the rule that replaced it: walk a selector's matches and take the
// first one that is actually visible.

import test from 'node:test';
import assert from 'node:assert/strict';
import { firstVisible } from '../lib/tester.js';

// Minimal stand-in for a Playwright page. `map` is selector -> visibility of
// each match, in DOM order; a selector mapped to `null` throws on count(), the
// way an invalid selector does in a real browser.
function fakePage(map) {
  return {
    locator(selector) {
      const matches = map[selector];
      return {
        count: async () => {
          if (matches === null) throw new Error(`invalid selector: ${selector}`);
          return (matches || []).length;
        },
        nth: (i) => ({
          selector,
          index: i,
          isVisible: async () => (matches || [])[i] === true,
        }),
      };
    },
  };
}

test('a hidden first match does not hide the visible one behind it', async () => {
  // Exactly the NextDivan shape: stock button hidden, theme's own button after it.
  const page = fakePage({ 'button:has-text("Add to cart")': [false, true] });
  const hit = await firstVisible(page, ['button:has-text("Add to cart")']);
  assert.ok(hit, 'the visible second match must be found');
  assert.equal(hit.index, 1);
  assert.equal(hit.selector, 'button:has-text("Add to cart")');
});

test('the first visible match wins when several are visible', async () => {
  const page = fakePage({ '.add-to-cart': [true, true] });
  const hit = await firstVisible(page, ['.add-to-cart']);
  assert.equal(hit.index, 0);
});

test('a selector with nothing visible falls through to the next one', async () => {
  const page = fakePage({
    '[data-button-action=add-to-cart]': [false],
    'button.add-to-cart': [false, false],
    'button:has-text("Add to cart")': [false, true],
  });
  const hit = await firstVisible(page, [
    '[data-button-action=add-to-cart]',
    'button.add-to-cart',
    'button:has-text("Add to cart")',
  ]);
  assert.equal(hit.selector, 'button:has-text("Add to cart")');
  assert.equal(hit.index, 1);
});

test('nothing visible anywhere returns null, so the caller can still report a skip', async () => {
  const page = fakePage({ '.add-to-cart': [false], '#add_to_cart': [] });
  assert.equal(await firstVisible(page, ['.add-to-cart', '#add_to_cart']), null);
});

test('a selector this browser rejects is skipped, not fatal', async () => {
  const page = fakePage({ 'button:has(.fa-cart)': null, '.add-to-cart': [true] });
  const hit = await firstVisible(page, ['button:has(.fa-cart)', '.add-to-cart']);
  assert.equal(hit.selector, '.add-to-cart');
});

test('a loose selector matching hundreds of nodes does not walk all of them', async () => {
  // Each check is a round trip to the browser, and anything a shopper can use is
  // near the front. The cap is what keeps a bad selector from stalling a run.
  const matches = new Array(400).fill(false);
  matches[399] = true;
  const page = fakePage({ '.fa-search': matches });
  assert.equal(await firstVisible(page, ['.fa-search']), null);
});

test('a single selector can be passed without wrapping it in an array', async () => {
  const page = fakePage({ '.add-to-cart': [false, true] });
  const hit = await firstVisible(page, '.add-to-cart');
  assert.equal(hit.index, 1);
});
