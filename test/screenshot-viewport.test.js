// The one test in the suite that needs a real browser, because what it is about
// only exists in a real one: `vh`, `vmin` and `vmax` are resolved against the
// viewport at paint time, and lib/screenshot.js deliberately changes the
// viewport while a page is loading.
//
// Growing it is what stops the browser dropping images it has decoded. But a
// page photographed at a viewport thousands of pixels tall is not the page
// anybody visits — every length written in viewport units is silently rewritten
// — so the viewport has to be put back before the shutter. That is the whole
// contract asserted here.
//
// Skips rather than fails when no browser is installed: this suite is otherwise
// pure and runs in seconds, and a missing Playwright download should not read
// as a broken capture pipeline.
import test from 'node:test';
import assert from 'node:assert/strict';
import { withPreparedPage, getBrowser } from '../lib/screenshot.js';

// Deliberately taller than a screenful, so settle() actually takes the grow
// path — a fixture that fits in the viewport would pass without proving a
// thing. 3vmax is the real rule this was found through: on the shop it came
// from it is 43px at a 1440-wide window and 184px photographed at 1440x6138.
const WIDTH = 1000;
const PAGE_PX = 5000;
const FIXTURE = `<!doctype html><html><head><meta charset="utf-8"><style>
  body { margin: 0 }
  #spacer { height: ${PAGE_PX}px; background: linear-gradient(#eee, #ccc) }
  #probe  { margin-top: 3vmax; height: 40px; background: #333 }
</style></head><body><div id="spacer"></div><div id="probe"></div></body></html>`;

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

test('a page is handed back at the viewport it was asked for, not the one it loaded at', async (t) => {
  if (!(await browserAvailable())) return t.skip('no Playwright browser installed');

  const seen = await withPreparedPage(
    FIXTURE_URL,
    WIDTH,
    (page) =>
      page.evaluate(() => ({
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
        marginTop: getComputedStyle(document.querySelector('#probe')).marginTop,
        docHeight: document.body.scrollHeight,
      })),
    { tall: true }
  );

  // 900 is the height withPreparedPage opens every context at. Had the grown
  // viewport survived, this would be the document height instead.
  assert.equal(seen.innerHeight, 900, 'the viewport is restored before the caller sees the page');
  assert.equal(seen.innerWidth, WIDTH, 'and the width it asked for is untouched');

  // The point of all of it. vmax is 3% of the larger side: 1000 wide against
  // 900 tall, so 30px. Photographed at the grown height it would be 3% of
  // ~5040 — about 151px of white space no visitor will ever see.
  assert.equal(seen.marginTop, '30px', '3vmax resolves against the real viewport');

  // Restoring must not cost the caller the page it is about to photograph:
  // `fullPage` shoots past the viewport, so the document is still whole.
  assert.ok(
    seen.docHeight >= PAGE_PX,
    `the whole document is still there (${seen.docHeight}px)`
  );
});

// The second half of "photographed at the size it is read at": the page also
// has to be photographed in the *state* it is read in. Walking it top to bottom
// is what makes reveal-on-scroll content appear, and the same scrolling puts
// every sticky header into its compact form. A header that stays compact leaves
// the space it used to fill as a white band — measured at 82px on a phone, 104
// on a tablet and 113 on a desktop capture of a real shop.
//
// The fixture is that header in miniature: a scroll listener that takes the tall
// part out of the flow past 50px and puts it back at the top, which is how the
// pattern is ordinarily written.
const STICKY_FIXTURE = `<!doctype html><html><head><meta charset="utf-8"><style>
  body { margin: 0 }
  #head { height: 120px; background: #234 }
  #head.stuck { position: fixed; top: 0; left: 0; right: 0; height: 40px }
  #spacer { height: ${PAGE_PX}px; background: linear-gradient(#eee, #ccc) }
</style></head><body>
  <div id="head"></div><div id="spacer"></div>
  <script>
    addEventListener('scroll', function () {
      document.getElementById('head').classList.toggle('stuck', window.scrollY > 50);
    });
  </script>
</body></html>`;

const STICKY_URL = 'data:text/html;charset=utf-8,' + encodeURIComponent(STICKY_FIXTURE);

test('a page walked top to bottom is photographed back in its at-rest state', async (t) => {
  if (!(await browserAvailable())) return t.skip('no Playwright browser installed');

  const seen = await withPreparedPage(
    STICKY_URL,
    WIDTH,
    (page) =>
      page.evaluate(() => {
        const head = document.getElementById('head');
        return {
          stuck: head.classList.contains('stuck'),
          headHeight: Math.round(head.getBoundingClientRect().height),
          position: getComputedStyle(head).position,
          scrollY: Math.round(window.scrollY),
        };
      }),
    { tall: true }
  );

  assert.equal(seen.scrollY, 0, 'the page is handed over at the top');
  // The load-bearing three. Without the return-to-top these read true / 40 /
  // fixed, and the picture has 80px of nothing where the header should be.
  assert.equal(seen.stuck, false, 'the scrolled-state class is released');
  assert.equal(seen.position, 'static', 'the header is back in the document flow');
  assert.equal(seen.headHeight, 120, 'and back to the height a visitor sees');
});

test.after(async () => {
  if (browserUsable) await (await getBrowser()).close().catch(() => {});
});
