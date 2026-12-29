// A page body buried under wrappers still has to be read as sections.
//
// extractPageSections drills into anything much taller than the viewport, on a
// budget of five levels. The budget used to be charged for peeling a wrapper as
// well as for splitting into children, and themes stack wrappers: measured on
// sofasbysaxon.simuldigital.agency/home-viewing-service, the page body was
//
//   section#wrapper > .container > .row > #content-wrapper >
//   section#main > section#content > .elementor > six real sections
//
// — six wrappers before anything splits. The budget ran out one level short, so
// all 4722px of the body came back as a single section and the report compared
// three sections (header, everything, footer) against the design's eight. The
// client's note was the plain version of it: "not check the complete section
// from this page".
//
// Needs a real browser, and skips rather than fails without one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { extractPageSections } from '../lib/sections.js';
import { getBrowser } from '../lib/screenshot.js';

const WIDTH = 1200;
const BLOCK_PX = 600; // four of these is far past the 1.8-viewport drill threshold

// The same shape, down to the empty aside the real page hangs off #wrapper —
// it is the reason "one qualifying child" is not "one child", and a rule that
// counted it as content would stop the peel at the first level.
const FIXTURE = `<!doctype html><html><head><meta charset="utf-8"><style>
  body { margin: 0; font-family: sans-serif }
  .block { height: ${BLOCK_PX}px }
  h2 { margin: 0; padding-top: 40px; font-size: 40px }
</style></head><body>
  <section id="wrapper">
    <aside id="notifications"></aside>
    <div class="container"><div class="row"><div id="content-wrapper">
      <section id="main"><section id="content"><div class="elementor">
        <div class="block"><h2>Home Viewing Service</h2></div>
        <div class="block"><h2>No Sales Pressure</h2></div>
        <div class="block"><h2>How it works</h2></div>
        <div class="block"><h2>Fancy seeing a sofa at home?</h2></div>
      </div></section></section>
    </div></div></div>
  </section>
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

test('a page body under six wrappers is read as its sections, not as one block', async (t) => {
  if (!(await browserAvailable())) return t.skip('no Playwright browser installed');

  const { sections } = await extractPageSections(FIXTURE_URL, WIDTH);

  assert.deepEqual(
    sections.map((s) => s.headingText),
    ['Home Viewing Service', 'No Sales Pressure', 'How it works', 'Fancy seeing a sofa at home?'],
    'each block is its own section, in page order'
  );

  // The failure this replaces did not look like an error — it looked like a
  // page with one section in it, and a report with one row.
  assert.ok(
    sections.every((s) => s.height < BLOCK_PX * 2),
    `no section is the whole page (heights: ${sections.map((s) => s.height).join(', ')})`
  );
});

test.after(async () => {
  if (browserUsable) await (await getBrowser()).close().catch(() => {});
});
