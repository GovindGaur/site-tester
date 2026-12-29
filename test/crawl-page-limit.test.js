// How far a crawl goes — see crawlPageLimit in lib/tester.js.
//
// Full Crawl and SEO Testing stop at the site's Max pages, as Broken links does.
// For a while they did not (9fb4a5c): they crawled the whole site, ignored Max
// pages and stopped only at a 50,000-page safety limit, with the field hidden
// from the form and the site row. It was asked for back — a client site is
// often checked a few dozen pages at a time, and a whole-site crawl of a shop
// holds the one-at-a-time run queue for hours.
//
// The real-browser half proves the engine reads the site's value: a five-page
// site with Max pages 2 is stopped at two — and says so — in SEO mode, and a
// Max pages above its size is crawled to the end without claiming it was cut.

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { chromium } from 'playwright';
import { runTests, crawlPageLimit, crawlsWithMaxPages } from '../lib/tester.js';

test('every crawling mode honours Max pages', () => {
  for (const mode of ['full', 'seo', 'links']) {
    assert.equal(crawlsWithMaxPages(mode), true, mode);
    assert.equal(crawlPageLimit(mode, 30), 30, mode);
    assert.equal(crawlPageLimit(mode, 100000), 100000, mode);
  }
});

test('the modes that do not crawl visit one page', () => {
  for (const mode of ['functionality', 'single', 'page']) {
    assert.equal(crawlsWithMaxPages(mode), false, mode);
    assert.equal(crawlPageLimit(mode, 30), 1, mode);
  }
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

// Five pages in a chain, each linking only to the next, so a crawl cut short
// at two cannot have reached the rest some other way.
function startSite() {
  const next = { '/': '/p1', '/p1': '/p2', '/p2': '/p3', '/p3': '/p4', '/p4': null };
  const server = http.createServer((req, res) => {
    const path = req.url.split('?')[0];
    if (!(path in next)) return res.writeHead(404, { 'content-type': 'text/html' }).end('gone');
    const link = next[path] ? `<a href="${next[path]}">next</a>` : '';
    res
      .writeHead(200, { 'content-type': 'text/html' })
      .end(`<!doctype html><html><head><title>${path}</title></head><body><h1>${path}</h1>${link}</body></html>`);
  });
  return new Promise((resolve) => server.listen(0, () => resolve(server)));
}

async function crawl(mode, maxPages) {
  const server = await startSite();
  const log = [];
  try {
    const results = await runTests({
      url: `http://127.0.0.1:${server.address().port}/`,
      mode,
      maxPages,
      crawlTabs: 1,
      emit: (type, d) => type === 'log' && log.push(d.msg),
    });
    return { results, log };
  } finally {
    server.close();
  }
}

test('an SEO crawl stops at the site’s Max pages and records that it was cut short', async (t) => {
  if (!(await browserAvailable())) return t.skip('no Chromium available');
  const { results, log } = await crawl('seo', 2);
  assert.equal(results.pages.length, 2);
  assert.equal(results.crawlLimit, 2);
  assert.equal(results.crawlCapped, true);
  assert.ok(log.some((m) => /Stopped at Max pages \(2\)/.test(m)), log.join('\n'));
});

test('a Max pages above the site’s size crawls to the end and is not called cut short', async (t) => {
  if (!(await browserAvailable())) return t.skip('no Chromium available');
  const { results } = await crawl('seo', 30);
  assert.equal(results.pages.length, 5);
  assert.equal(results.crawlCapped, false);
});

test('a broken-links crawl stops at Max pages too', async (t) => {
  if (!(await browserAvailable())) return t.skip('no Chromium available');
  const { results } = await crawl('links', 2);
  assert.equal(results.pages.length, 2);
  assert.equal(results.crawlCapped, true);
});
