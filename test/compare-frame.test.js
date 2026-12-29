// The Compare pane's live frame, end to end.
//
// This is the failure that started it, reproduced: sofasbysaxon's currency
// modal could not be dismissed inside the pane, because a cross-origin frame
// cannot write the cookie the answer lives in. Clicking "British Pound" changed
// nothing, reloading brought the modal straight back, and every click aimed at
// the page landed on the overlay instead — so the page could not be browsed and
// nothing in it could be compared against a design.
//
// The two frames below are that experiment: the same gated page, framed the old
// way and the new one. The direct frame is the control. Without it this would
// assert that a page with no gate has no gate.
//
// Both frames are served by one server on two hostnames — localhost for the
// parent, 127.0.0.1 for the frame — because that is exactly the arrangement
// proxyOrigin() sets up, and a same-origin frame would prove nothing.
//
// Needs a real browser, and skips rather than fails without one.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { rewriteHtml } from '../lib/proxy.js';
import { getBrowser } from '../lib/screenshot.js';

// Raised by script after a delay, the way a real one is — a gate that is in the
// markup would pass on the first run of the rule and prove nothing about the
// watch window that exists for this case.
const GATE_DELAY_MS = 1200;

const FIXTURE = `<!doctype html><html><head><meta charset="utf-8"><style>
  body { margin: 0; font-family: sans-serif }
  #page { height: 2000px; padding-top: 120px }
  #currencySelectorModal { position: fixed; inset: 0; z-index: 1050; display: flex;
                           align-items: center; justify-content: center }
  .modal-backdrop { position: fixed; inset: 0; background: rgba(0,0,0,.5); z-index: 1040 }
  .card { background: #fff; padding: 40px; width: 420px }
</style></head><body>
  <div id="page"><h1 id="hero">Home Viewing Service</h1></div>
  <script>
    setTimeout(function () {
      var back = document.createElement('div');
      back.className = 'modal-backdrop';
      var modal = document.createElement('div');
      modal.id = 'currencySelectorModal';
      modal.className = 'modal in';
      modal.innerHTML = '<div class="card"><h2>Choose Your Currency</h2>' +
                        '<button>British Pound</button></div>';
      document.body.appendChild(back);
      document.body.appendChild(modal);
      document.body.style.overflow = 'hidden';
    }, ${GATE_DELAY_MS});
  </script>
</body></html>`;

const parentPage = (frameSrc) =>
  `<!doctype html><meta charset="utf-8"><body style="margin:0">
   <iframe id="f" src="${frameSrc}" style="width:900px;height:600px;border:0"></iframe>`;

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

// One server, reached under two hostnames. `/site` is the site as it really is;
// `/proxy` is that same document after rewriteHtml, which is what the route in
// server.js serves.
function startSite() {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    if (url.pathname === '/site') return res.end(FIXTURE);
    if (url.pathname === '/proxy') {
      const port = server.address().port;
      return res.end(
        rewriteHtml(FIXTURE, {
          baseUrl: `http://127.0.0.1:${port}/site`,
          proxyPrefix: '/proxy?u=',
          hideGates: true,
        })
      );
    }
    if (url.pathname === '/parent') return res.end(parentPage(url.searchParams.get('f') || ''));
    res.statusCode = 404;
    res.end('no');
  });
  return new Promise((resolve) => server.listen(0, () => resolve(server)));
}

// What the frame looks like once the gate has had every chance to appear.
async function gateStateIn(page, port, path) {
  await page.goto(
    `http://localhost:${port}/parent?f=` + encodeURIComponent(`http://127.0.0.1:${port}${path}`),
    { waitUntil: 'domcontentloaded' }
  );
  // Past the delay, and past a couple of turns of the rule's watch interval.
  await page.waitForTimeout(GATE_DELAY_MS + 2000);

  // By being a child, not by URL: the parent's own address carries the frame's
  // in its query string, so matching on the hostname finds the parent first.
  const frame = page.frames().find((f) => f.parentFrame());
  assert.ok(frame, 'the frame loaded');
  return frame.evaluate(() => {
    const modal = document.querySelector('#currencySelectorModal');
    const backdrop = document.querySelector('.modal-backdrop');
    const shown = (el) => !!el && getComputedStyle(el).display !== 'none';
    const centre = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
    return {
      raised: !!modal,
      modalShown: shown(modal),
      backdropShown: shown(backdrop),
      modalAtCentre: !!modal && !!centre && modal.contains(centre),
    };
  });
}

test('a gate raised inside the live pane is cleared, and the page underneath is reachable', async (t) => {
  if (!(await browserAvailable())) return t.skip('no Playwright browser installed');

  const server = await startSite();
  const port = server.address().port;
  const browser = await getBrowser();
  const context = await browser.newContext({ viewport: { width: 1000, height: 700 } });
  try {
    const page = await context.newPage();

    // The control: framed straight off the site, which is what the pane did
    // before. The gate goes up and stays up.
    const direct = await gateStateIn(page, port, '/site');
    assert.equal(direct.raised, true, 'the fixture does raise a gate');
    assert.equal(direct.modalShown, true, 'and framed directly it stands');
    assert.equal(direct.modalAtCentre, true, 'over the middle of the page, swallowing clicks');

    // Through the proxy, where the rule is injected into the document.
    const proxied = await gateStateIn(page, port, '/proxy');
    assert.equal(proxied.raised, true, 'the site still raises it — we do not stop that');
    assert.equal(proxied.modalShown, false, 'but it is taken down');
    assert.equal(proxied.backdropShown, false, 'and so is the layer dimming the page');
    assert.equal(proxied.modalAtCentre, false, 'the middle of the pane is the page again');
  } finally {
    await context.close().catch(() => {});
    server.close();
  }
});

test('the scroll lock a gate arrived with is released too', async (t) => {
  if (!(await browserAvailable())) return t.skip('no Playwright browser installed');

  const server = await startSite();
  const port = server.address().port;
  const browser = await getBrowser();
  const context = await browser.newContext({ viewport: { width: 1000, height: 700 } });
  try {
    const page = await context.newPage();
    await page.goto(
      `http://localhost:${port}/parent?f=` + encodeURIComponent(`http://127.0.0.1:${port}/proxy`),
      { waitUntil: 'domcontentloaded' }
    );
    await page.waitForTimeout(GATE_DELAY_MS + 2000);
    // By being a child, not by URL: the parent's own address carries the frame's
  // in its query string, so matching on the hostname finds the parent first.
  const frame = page.frames().find((f) => f.parentFrame());

    // Hiding the modal is not enough on its own: the theme pinned the document
    // when it opened one, and a pane you cannot scroll is a pane showing one
    // screenful of a 2000px page.
    const scrolled = await frame.evaluate(async () => {
      window.scrollTo(0, 400);
      await new Promise((r) => setTimeout(r, 100));
      return { overflowY: getComputedStyle(document.body).overflowY, scrollY: Math.round(window.scrollY) };
    });
    assert.notEqual(scrolled.overflowY, 'hidden', 'the lock is off');
    assert.equal(scrolled.scrollY, 400, 'and the page actually moves');
  } finally {
    await context.close().catch(() => {});
    server.close();
  }
});

test.after(async () => {
  if (browserUsable) await (await getBrowser()).close().catch(() => {});
});
