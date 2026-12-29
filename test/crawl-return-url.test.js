// A crawl must not loop on return-to links.
//
// PrestaShop's login, registration and password-recovery pages each link to
// the others with `?back=<the page you are on>`. Keyed with that value kept,
// every hop was a new URL one level more deeply encoded than the last, and a
// Full Crawl of a live shop ran past 8,000 "pages" of the same
// three. canonical() drops query values that are URLs, so each is one page.

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { chromium } from 'playwright';
import { runTests, canonical } from '../lib/tester.js';

test('a return-to URL in the query does not make a page new', () => {
  const a = 'https://x.test/password-recovery?back=https%3A%2F%2Fx.test%2Fguest-tracking';
  const b = 'https://x.test/password-recovery?back=https%3A%2F%2Fx.test%2Fregistration%3Fback%3Dhttps%253A%252F%252Fx.test%252Flogin';
  assert.equal(canonical(a), canonical(b));
  assert.equal(canonical(a), 'https://x.test/password-recovery');
  assert.equal(canonical('https://x.test/login?redirect=%2Fmy-account'), 'https://x.test/login');
  assert.equal(canonical('https://x.test/login?next=//x.test/a'), 'https://x.test/login');
});

test('a relative return-to path carrying its own query does not make a page new', () => {
  const a = 'https://x.test/login?back=my-account%3Fback%3Dhttps%253A%252F%252Fx.test%252Flogin';
  const b = 'https://x.test/login?back=my-account%3Fback%3Dhttps%3A%2F%2Fx.test%2Flogin%3Fback%3Dmy-account';
  assert.equal(canonical(a), 'https://x.test/login');
  assert.equal(canonical(b), 'https://x.test/login');
});

test('ordinary query values still make a page distinct', () => {
  assert.notEqual(canonical('https://x.test/shop?page=2'), canonical('https://x.test/shop?page=3'));
  assert.equal(canonical('https://x.test/login?q=my-account'), 'https://x.test/login?q=my-account');
  assert.equal(canonical('https://x.test/shop?order=price&back=https%3A%2F%2Fx.test%2F'), 'https://x.test/shop?order=price');
});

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

// Three pages, each linking to the other two with `?back=` set to itself, as PrestaShop does.
function startSite() {
  const pages = ['/login', '/registration', '/password-recovery'];
  const server = http.createServer((req, res) => {
    const here = `http://${req.headers.host}${req.url}`;
    const path = req.url.split('?')[0];
    const others = path === '/' ? pages : pages.filter((p) => p !== path);
    if (path !== '/' && !pages.includes(path)) return res.writeHead(404).end('gone');
    const links = others
      .map((p) => `<a href="${p}?back=${encodeURIComponent(here)}">${p}</a>`)
      .concat(`<a href="/login?back=${encodeURIComponent(`my-account?back=${here}`)}">login</a>`)
      .join(' ');
    res
      .writeHead(200, { 'content-type': 'text/html' })
      .end(`<!doctype html><html><head><title>${path}</title></head><body><h1>${path}</h1>${links}</body></html>`);
  });
  return new Promise((resolve) => server.listen(0, () => resolve(server)));
}

test('a crawl of pages that link to each other with ?back= visits each once', async (t) => {
  if (!(await browserAvailable())) return t.skip('no Chromium available');
  const server = await startSite();
  try {
    const results = await runTests({
      url: `http://127.0.0.1:${server.address().port}/`,
      mode: 'seo',
      crawlTabs: 1,
    });
    assert.equal(results.pages.length, 4);
    assert.equal(results.crawlCapped, false);
  } finally {
    server.close();
  }
});

// /my-account sends a signed-out visitor to /login, and the header links to both.
function startAccountSite() {
  const html = (body) => `<!doctype html><html><head><title>t</title></head><body>${body}</body></html>`;
  const server = http.createServer((req, res) => {
    const path = req.url.split('?')[0];
    if (path === '/my-account') return res.writeHead(302, { location: '/login?back=my-account' }).end();
    if (path === '/' || path === '/login') {
      return res
        .writeHead(200, { 'content-type': 'text/html' })
        .end(html('<a href="/my-account">account</a> <a href="/login?back=my-account">log in</a>'));
    }
    res.writeHead(404).end('gone');
  });
  return new Promise((resolve) => server.listen(0, () => resolve(server)));
}

test('a page a redirect already landed on is not crawled again', async (t) => {
  if (!(await browserAvailable())) return t.skip('no Chromium available');
  const server = await startAccountSite();
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const results = await runTests({ url: `${base}/`, mode: 'seo', crawlTabs: 1 });
    assert.deepEqual(results.pages.map((p) => p.url), [`${base}/`, `${base}/my-account`]);
    assert.equal(results.pages[1].finalUrl, `${base}/login?back=my-account`);
  } finally {
    server.close();
  }
});
