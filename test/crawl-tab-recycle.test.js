// Crawl tabs are opened fresh every TAB_RECYCLE_PAGES pages — see the crawl
// pool in runTests, lib/tester.js.
//
// A tab used to keep one page for the whole crawl, and Chromium holds a page's
// renderer at the high-water mark of everything it has loaded: on a shop-like
// fixture one tab peaked at 1.9GB over 200 pages, against 228–574MB recycled
// every 10–20. Four of those, on a host that bills RAM by the minute.
//
// Two things are pinned. That the recycling happens: each fixture page counts
// itself in sessionStorage, which belongs to the tab, and reports the count —
// so a run over more pages than the interval must never see a count above it.
// And that nothing else changes: every page is still crawled and loads, and the
// context is kept, so a cookie set on the first page is still sent after the
// tab has been replaced (it is where a shop keeps its session, and the
// functionality tests run on that context after the crawl).
//
// Needs a real browser, and skips rather than fails without one.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { chromium } from 'playwright';
import { runTests, TAB_RECYCLE_PAGES } from '../lib/tester.js';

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

const PAGES = TAB_RECYCLE_PAGES * 2 + 5;

// A chain /p0 → /p1 → … so one tab visits them in order. Each page counts
// itself in sessionStorage and beacons the count back.
function startSite() {
  const counts = [];
  const cookieSeen = [];
  const server = http.createServer((req, res) => {
    const [path, query] = req.url.split('?');
    if (path === '/count') {
      counts.push(Number(new URLSearchParams(query).get('n')));
      return res.writeHead(204).end();
    }
    const m = /^\/p(\d+)$/.exec(path) || (path === '/' ? [null, '0'] : null);
    if (!m) return res.writeHead(404, { 'content-type': 'text/html' }).end('gone');
    const n = Number(m[1]);
    if (n > 0) cookieSeen.push(/(^|;\s*)visitor=1/.test(req.headers.cookie || ''));
    const next = n + 1 < PAGES ? `<a href="/p${n + 1}">next</a>` : '';
    res
      .writeHead(200, {
        'content-type': 'text/html',
        ...(n === 0 ? { 'set-cookie': 'visitor=1; Path=/' } : {}),
      })
      .end(
        `<!doctype html><html><head><title>p${n}</title></head><body><h1>p${n}</h1>${next}` +
          `<script>var c=(+sessionStorage.getItem('n')||0)+1;sessionStorage.setItem('n',c);` +
          `fetch('/count?n='+c);</script></body></html>`
      );
  });
  return new Promise((resolve) => server.listen(0, () => resolve({ server, counts, cookieSeen })));
}

test('a long one-tab crawl replaces its page every TAB_RECYCLE_PAGES pages and still crawls everything', async (t) => {
  if (!(await browserAvailable())) return t.skip('no Chromium available');
  const { server, counts, cookieSeen } = await startSite();
  let results;
  try {
    results = await runTests({
      url: `http://127.0.0.1:${server.address().port}/`,
      mode: 'links',
      maxPages: PAGES,
      crawlTabs: 1,
    });
  } finally {
    server.close();
  }

  assert.equal(results.pages.length, PAGES);
  assert.ok(results.pages.every((p) => p.ok), 'a page failed to load');

  assert.ok(counts.length >= PAGES - 1, `only ${counts.length} pages reported in`);
  assert.equal(Math.max(...counts), TAB_RECYCLE_PAGES, 'the tab was never replaced, or replaced early');
  assert.equal(counts.filter((c) => c === 1).length, Math.ceil(PAGES / TAB_RECYCLE_PAGES));

  assert.ok(cookieSeen.length > TAB_RECYCLE_PAGES, 'not enough pages to cross a recycle');
  assert.ok(cookieSeen.every(Boolean), 'the cookie from the first page was lost when the tab was replaced');
});
