// A page that is itself a 404 does not also "request a file that does not exist".
//
// Chrome logs the document's own error status to the console as "Failed to load
// resource: … 404", and that line was stored as the page's JS error. A crawl of
// a live shop listed the same five missing pages twice — under
// Failed pages, and under JS errors with a fix that sent somebody into DevTools
// looking for a resource that was never requested. A missing script on a page
// that loaded must still be reported.

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { chromium } from 'playwright';
import { runTests } from '../lib/tester.js';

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

function startSite() {
  const html = (body) => `<!doctype html><html><head><title>t</title></head><body>${body}</body></html>`;
  const server = http.createServer((req, res) => {
    if (req.url === '/') {
      return res.writeHead(200, { 'content-type': 'text/html' }).end(html('<a href="/gone">gone</a> <a href="/script">script</a>'));
    }
    if (req.url === '/script') {
      return res.writeHead(200, { 'content-type': 'text/html' }).end(html('<script src="/missing.js"></script>'));
    }
    res.writeHead(404, { 'content-type': 'text/html' }).end(html('<h1>Not found</h1>'));
  });
  return new Promise((resolve) => server.listen(0, () => resolve(server)));
}

test('a missing page is a failed page, not a JS error; a missing script still is one', async (t) => {
  if (!(await browserAvailable())) return t.skip('no Chromium available');
  const server = await startSite();
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const results = await runTests({ url: `${base}/`, mode: 'seo', crawlTabs: 1 });
    const page = (path) => results.pages.find((p) => p.url === base + path);

    assert.equal(page('/gone').status, 404);
    assert.deepEqual(page('/gone').jsErrors, []);

    assert.equal(page('/script').status, 200);
    assert.equal(page('/script').jsErrors.length, 1);
    assert.match(page('/script').jsErrors[0], /status of 404/);
  } finally {
    server.close();
  }
});
