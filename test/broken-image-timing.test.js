// A broken image that answers late must still be found — see settleImages in
// lib/tester.js.
//
// The broken-image check reads each <img> right after `load`, and `load` does
// not wait for lazy images. A lazy image whose server is slow to say 404 is
// still downloading at that moment, so it was neither complete nor broken and
// went unreported. On a live homepage this was the difference between a broken
// banner found on a 1.6-second load and missed on a 7.8-second one.
//
// Three images, each a case the wait has to get right: one broken and late
// (must be found), one broken but far below the fold and never requested (must
// cost nothing — it is not reported now and was not before), and one that
// never answers at all (the wait must give up, not hang the crawl).

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { chromium } from 'playwright';
import { auditOnePage } from '../lib/tester.js';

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

const LATE_MS = 2000;

function startSite() {
  const hits = new Map();
  const hanging = [];
  const server = http.createServer((req, res) => {
    const path = req.url.split('?')[0];
    hits.set(path, (hits.get(path) || 0) + 1);
    if (path === '/') {
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end(`<!doctype html><html><head><title>Images</title></head><body>
        <img loading="lazy" src="/late-broken.png" width="200" height="100" alt="late">
        <img loading="lazy" src="/never-answers.png" width="200" height="100" alt="hang">
        <div style="height:20000px"></div>
        <img loading="lazy" src="/far-below.png" width="200" height="100" alt="far">
      </body></html>`);
    }
    if (path === '/late-broken.png') return setTimeout(() => res.writeHead(404).end(), LATE_MS);
    if (path === '/never-answers.png') return hanging.push(res); // held open
    res.writeHead(404).end();
  });
  return new Promise((resolve) =>
    server.listen(0, () => resolve({ server, port: server.address().port, hits, hanging }))
  );
}

test('a broken image that answers after load is still reported', { timeout: 60000 }, async (t) => {
  if (!(await browserAvailable())) return t.skip('Chromium is not installed');
  const site = await startSite();
  try {
    const t0 = Date.now();
    const record = await auditOnePage(`http://127.0.0.1:${site.port}/`);
    const took = Date.now() - t0;

    const broken = record.brokenImages.map((u) => new URL(u).pathname);
    assert.ok(broken.includes('/late-broken.png'), `late broken image found (got ${JSON.stringify(broken)})`);

    // Never requested, so never waited for and never judged — as before.
    assert.equal(site.hits.get('/far-below.png') || 0, 0, 'the far-below lazy image was not requested');
    assert.ok(!broken.includes('/far-below.png'));

    // Still downloading when the wait gave up: not broken, just unfinished.
    assert.ok(!broken.includes('/never-answers.png'), 'an unanswered image is not called broken');
    // The wait is capped, so the image that never answers costs seconds, not
    // the 35-second navigation timeout.
    assert.ok(took < 20000, `page took ${took}ms`);
  } finally {
    for (const res of site.hanging) res.destroy();
    site.server.close();
  }
});
