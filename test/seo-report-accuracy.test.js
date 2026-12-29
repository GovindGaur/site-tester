// Findings a review of a real report showed were wrong, or missing.
//
// Run v0.3 of a live shop was checked against the live site row
// by row. About a dozen SEO rows were the same login, registration and password
// pages crawled under several `?back=` URLs and reported as each other's
// duplicates; /my-account was flagged for the 302 every account page sends a
// signed-out visitor; and four sitemap entries nothing linked to went
// unreported because the crawl never reached them. Each case is pinned here,
// along with the case either side of it that must still be reported.

import test from 'node:test';
import assert from 'node:assert/strict';
import { atomicIssues } from '../lib/issues.js';
import { crawlKey } from '../lib/crawlkey.js';

const page = (url, meta = {}, extra = {}) => ({ url, ok: true, status: 200, seo: [], seoMeta: meta, internalLinks: [], ...extra });
const issues = (results, rule) =>
  atomicIssues(results).filter((i) => i.type === 'SEO' && i.key.endsWith('|' + rule));

test('a named return-to parameter does not make a page new, whatever it holds', () => {
  assert.equal(crawlKey('https://x.test/login?back=my-account'), 'https://x.test/login');
  assert.equal(crawlKey('https://x.test/login?redirect_to=cart'), 'https://x.test/login');
  assert.equal(crawlKey('https://x.test/login?returnUrl=%2Fcheckout'), 'https://x.test/login');
  assert.equal(crawlKey('https://x.test/shop?page=2'), 'https://x.test/shop?page=2');
});

test('URLs that name the same canonical are not duplicates of each other', () => {
  const login = { title: 'Login', canonical: 'https://x.test/login' };
  const found = issues(
    {
      pages: [
        page('https://x.test/login?back=my-account', login),
        page('https://x.test/login?back=my-account?back=https%3A%2F%2Fx.test%2Flogin', login),
      ],
    },
    'duplicate-title'
  );
  assert.deepEqual(found, []);
});

test('a different page sharing the title is still a duplicate', () => {
  const found = issues(
    {
      pages: [
        page('https://x.test/login?back=a', { title: 'Login', canonical: 'https://x.test/login' }),
        page('https://x.test/login?back=b', { title: 'Login', canonical: 'https://x.test/login' }),
        page('https://x.test/trade-login', { title: 'Login', canonical: 'https://x.test/trade-login' }),
      ],
    },
    'duplicate-title'
  );
  assert.deepEqual(found.map((i) => i.url).sort(), ['https://x.test/login?back=a', 'https://x.test/trade-login']);
  assert.match(found.find((i) => i.url.includes('trade')).detail, /1 other page/);
});

test('an account page sending a signed-out visitor to log in is not a bad redirect', () => {
  const toLogin = page('https://x.test/my-account', {}, {
    redirectChain: [{ url: 'https://x.test/my-account', status: 302 }],
    finalUrl: 'https://x.test/login?back=my-account',
  });
  assert.deepEqual(issues({ pages: [toLogin] }, 'temporary-redirect'), []);

  const elsewhere = page('https://x.test/old-sale', {}, {
    redirectChain: [{ url: 'https://x.test/old-sale', status: 302 }],
    finalUrl: 'https://x.test/sale',
  });
  assert.equal(issues({ pages: [elsewhere] }, 'temporary-redirect').length, 1);
});

const sitemapRun = (extra = {}) => ({
  startUrl: 'https://x.test/',
  crawlLimit: 50000,
  crawlCapped: false,
  sitemapUrls: ['https://x.test/', 'https://x.test/beds/', 'https://x.test/home/sample-product', 'https://other.test/page'],
  pages: [
    page('https://x.test/', {}, { internalLinks: ['https://x.test/beds'] }),
    page('https://x.test/beds'),
  ],
  ...extra,
});

test('a sitemap entry a complete crawl never reached is reported as unlinked', () => {
  const found = issues(sitemapRun(), 'orphan-page');
  assert.deepEqual(found.map((i) => i.url), ['https://x.test/home/sample-product']);
  assert.match(found[0].detail, /never reached it/);
});

test('an unreached sitemap entry says nothing when the crawl stopped early', () => {
  assert.deepEqual(issues(sitemapRun({ crawlCapped: true }), 'orphan-page'), []);
  assert.deepEqual(issues(sitemapRun({ crawlLimit: 1 }), 'orphan-page'), []);
});
