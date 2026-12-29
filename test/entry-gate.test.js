// The currency picker, the country chooser, the newsletter pop-up: a page that
// asks a question before it will show itself.
//
// Compare used to photograph and measure whatever was in front of it. On a real
// run — sofasbysaxon.simuldigital.agency/home-viewing-service — #currencySelectorModal
// was still up when the page was measured, so "Choose Your Currency" was
// extracted as the page's second section and compared against the design's hero:
// the client's report read "Font size: Figma is 14px but the page is 11px" and
// "Text starts 744px further left", about a modal that is not in the design at
// all. dismissOverlays() knew the word "cookie" and nothing else.
//
// Needs a real browser, and skips rather than fails without one — the rest of
// the suite is pure and runs in seconds.
import test from 'node:test';
import assert from 'node:assert/strict';
import { withPreparedPage, getBrowser } from '../lib/screenshot.js';

const WIDTH = 1200;

// Modelled on the real one: a Bootstrap modal over a dimming backdrop, with the
// page behind it scroll-locked. The site header is the control — fixed, and
// nobody's idea of a gate. Hiding that instead would be the opposite bug.
const FIXTURE = `<!doctype html><html><head><meta charset="utf-8"><style>
  body { margin: 0; overflow: hidden; font-family: sans-serif }
  #page { height: 3000px; background: #fff; padding-top: 200px }
  .site-header { position: fixed; top: 0; left: 0; right: 0; height: 80px; background: #222; color: #fff }
  .modal-backdrop { position: fixed; inset: 0; background: rgba(0,0,0,.5); z-index: 1040 }
  #currencySelectorModal { position: fixed; inset: 0; z-index: 1050; display: flex;
                           align-items: center; justify-content: center }
  .card { background: #fff; padding: 40px; width: 420px }
</style></head><body>
  <div class="site-header">Sofas by Saxon — Chesterfield Sofas</div>
  <div id="page"><h1 id="hero">Home Viewing Service</h1></div>
  <div class="modal-backdrop"></div>
  <div id="currencySelectorModal" class="modal in">
    <div class="card"><h2>Choose Your Currency</h2><button>British Pound</button></div>
  </div>
</body></html>`;

const FIXTURE_URL = 'data:text/html;charset=utf-8,' + encodeURIComponent(FIXTURE);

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

test('a currency gate is down before the page is measured', async (t) => {
  if (!(await browserAvailable())) return t.skip('no Playwright browser installed');

  const seen = await withPreparedPage(FIXTURE_URL, WIDTH, (page) =>
    page.evaluate(() => {
      const shown = (sel) => {
        const el = document.querySelector(sel);
        return el ? getComputedStyle(el).display !== 'none' : false;
      };
      return {
        modal: shown('#currencySelectorModal'),
        backdrop: shown('.modal-backdrop'),
        header: shown('.site-header'),
        bodyOverflowY: getComputedStyle(document.body).overflowY,
        // What a visitor would actually be looking at, mid-viewport.
        modalAtCentre: !!document
          .querySelector('#currencySelectorModal')
          ?.contains(document.elementFromPoint(window.innerWidth / 2, window.innerHeight / 2)),
      };
    })
  );

  assert.equal(seen.modal, false, 'the gate is hidden');
  assert.equal(seen.backdrop, false, 'and so is the layer dimming the page behind it');
  assert.notEqual(seen.bodyOverflowY, 'hidden', 'the scroll lock it came with is released');
  assert.equal(seen.modalAtCentre, false, 'the middle of the page is the page, not the modal');

  // The other half of the contract. A fixed site header is ordinary furniture;
  // a rule loose enough to take it out would empty the screenshot.
  assert.equal(seen.header, true, 'a fixed header that is not a gate is left alone');
});

// The opposite bug, measured on hf4you's product page. The sticky header's class
// is `sdpb-region--header`, and "region" matched; the sticky buying panel says
// "Free Delivery to your room of choice", and "delivery to" matched. Both were
// hidden, so the Design Match capture had no header and no title, price,
// options or Add to Basket — and reported the page as matching the design.
const HF4YOU = `<!doctype html><html><head><meta charset="utf-8"><style>
  body { margin: 0; font-family: sans-serif }
  .sdpb-region--header { position: sticky; top: 0; z-index: 900; height: 185px; background: #f3f3ed }
  .cols { display: flex }
  .gallery { width: 1255px; height: 3000px; background: #eee }
  .sdpb-columns__cell { position: sticky; top: -220px; width: 525px; height: 1276px; margin-left: 80px }
  .CookieConsent { position: fixed; bottom: 0; left: 0; right: 0; height: 90px; background: #000; color: #fff }
  .ask { position: sticky; top: 0; height: 60px }
</style></head><body>
  <div class="sdpb-page sdpb-region sdpb-region--header"><a href="/">hf4you</a><nav><a href="/beds">Beds</a></nav></div>
  <div class="cols">
    <div class="gallery"></div>
    <div class="sdpb-columns__cell"><h1>Hf4you Black Quilted Ortho Memory Foam Divan Bed</h1>
      <button>Add to Basket</button><p>Free Delivery to your room of choice</p><p>Privacy and returns</p></div>
  </div>
  <div class="CookieConsent">Accept all</div>
  <div class="ask" role="dialog">Pick a size first</div>
</body></html>`;

test('a sticky panel or a header that happens to say a gate word is left alone', async (t) => {
  if (!(await browserAvailable())) return t.skip('no Playwright browser installed');
  const seen = await withPreparedPage('data:text/html;charset=utf-8,' + encodeURIComponent(HF4YOU), 1920, (page) =>
    page.evaluate(() => {
      const shown = (sel) => getComputedStyle(document.querySelector(sel)).display !== 'none';
      return {
        header: shown('.sdpb-region--header'),
        panel: shown('.sdpb-columns__cell'),
        cookie: shown('.CookieConsent'),
        stickyDialog: shown('.ask'),
      };
    })
  );
  assert.equal(seen.header, true, '"region" inside a header class is not a region picker');
  assert.equal(seen.panel, true, 'a sticky buying panel is part of the page');
  // Still gates: a camelCase class names one, and a sticky element that says it is a dialog is one.
  assert.equal(seen.cookie, false, 'CookieConsent is a cookie banner');
  assert.equal(seen.stickyDialog, false);
});

test.after(async () => {
  if (browserUsable) await (await getBrowser()).close().catch(() => {});
});
