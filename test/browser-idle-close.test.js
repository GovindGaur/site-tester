// The shared Chromium closes when nothing is using it — see getBrowser and
// BROWSER_IDLE_MS in lib/screenshot.js.
//
// It used to be launched by the first Compare, review capture or issue
// screenshot and then kept until the next deploy: a headless browser and its
// renderer sitting idle on the server for days, on a host that bills RAM by
// the minute (Railway's memory line stayed raised for hours after a single
// Compare). It now closes after a quiet spell.
//
// What must not change is everything a caller relies on: a capture still in
// progress — an open context, however long it runs — is never closed out from
// under, and the next getBrowser() after a close hands back a working browser.
//
// Needs a real browser, and skips rather than fails without one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { getBrowser, BROWSER_IDLE_MS } from '../lib/screenshot.js';

const IDLE = 300;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

let browserUsable = null;
async function browserAvailable() {
  if (browserUsable === null) {
    try {
      await getBrowser({ idleMs: IDLE });
      browserUsable = true;
    } catch {
      browserUsable = false;
    }
  }
  return browserUsable;
}

test('the production idle window is minutes, not seconds', () => {
  // Long enough that a person clicking through Compare keeps one warm browser;
  // a cold launch on every click is what sharing it was for in the first place.
  assert.ok(BROWSER_IDLE_MS >= 60 * 1000, `${BROWSER_IDLE_MS}ms`);
});

test('the shared browser closes once nothing has used it for the idle window', async (t) => {
  if (!(await browserAvailable())) return t.skip('no Playwright browser installed');
  const browser = await getBrowser({ idleMs: IDLE });
  assert.equal(browser.isConnected(), true);
  await wait(IDLE * 4);
  assert.equal(browser.isConnected(), false, 'an idle browser was left running');
});

test('a capture still in progress keeps the browser open past the idle window', async (t) => {
  if (!(await browserAvailable())) return t.skip('no Playwright browser installed');
  const browser = await getBrowser({ idleMs: IDLE });
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.setContent('<h1>still capturing</h1>');
  await wait(IDLE * 4);
  assert.equal(browser.isConnected(), true, 'closed in the middle of a capture');
  assert.equal(await page.textContent('h1'), 'still capturing');
  await context.close();
  await wait(IDLE * 4);
  assert.equal(browser.isConnected(), false, 'not closed once the capture finished');
});

test('the next caller after an idle close gets a fresh, working browser', async (t) => {
  if (!(await browserAvailable())) return t.skip('no Playwright browser installed');
  const first = await getBrowser({ idleMs: IDLE });
  await wait(IDLE * 4);
  assert.equal(first.isConnected(), false);
  const second = await getBrowser({ idleMs: IDLE });
  assert.notEqual(second, first);
  assert.equal(second.isConnected(), true);
  const context = await second.newContext();
  const page = await context.newPage();
  await page.setContent('<p>ok</p>');
  assert.equal(await page.textContent('p'), 'ok');
  await context.close();
  await second.close();
});
