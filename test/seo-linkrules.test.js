// The site-wide link and URL checks in lib/issues.js.
//
// These are tested against synthetic crawls rather than against a real one on
// purpose: the site this was built for is clean on every one of them, so a real
// run proves only that nothing was found — which is exactly what a rule that
// never fires also looks like. Each test below makes the rule fire, and each
// negative test makes sure it stays quiet when it should.

import test from 'node:test';
import assert from 'node:assert/strict';
import { atomicIssues } from '../lib/issues.js';

/** A crawl of `pages`, shaped the way lib/tester.js records one. */
const crawl = (pages) => ({
  pages: pages.map((p) => ({
    status: 200,
    ok: true,
    seo: [],
    seoMeta: null,
    internalLinks: [],
    externalLinks: [],
    ...p,
  })),
});

const seoKeys = (results) =>
  atomicIssues(results)
    .filter((i) => i.type === 'SEO')
    .map((i) => i.key.split('|')[2]);

const ruleFired = (results, rule) => seoKeys(results).includes(rule);

/* ---------------- Broken internal links ---------------- */

test('a link to a crawled page that errors is a broken internal link', () => {
  const r = crawl([
    { url: 'https://x.test/', internalLinks: ['https://x.test/gone'] },
    { url: 'https://x.test/gone', status: 404, ok: false },
  ]);
  assert.ok(ruleFired(r, 'broken-internal-link'));
});

test('the broken link is reported against the page holding it, not the target', () => {
  const r = crawl([
    { url: 'https://x.test/a', internalLinks: ['https://x.test/gone'] },
    { url: 'https://x.test/b', internalLinks: ['https://x.test/gone'] },
    { url: 'https://x.test/gone', status: 404, ok: false },
  ]);
  const broken = atomicIssues(r).filter((i) => i.key.includes('broken-internal-link'));
  // Two pages link to it, so two edits are needed — one issue each.
  assert.equal(broken.length, 2);
  assert.deepEqual(
    broken.map((i) => i.url).sort(),
    ['https://x.test/a', 'https://x.test/b']
  );
});

test('a link to a URL the crawl never visited is unknown, not broken', () => {
  // Nothing fetched /elsewhere, so its status is not known. Reporting it as
  // broken would invent a finding out of an absence.
  const r = crawl([{ url: 'https://x.test/', internalLinks: ['https://x.test/elsewhere'] }]);
  assert.ok(!ruleFired(r, 'broken-internal-link'));
});

test('a link to a page that redirects is not broken', () => {
  const r = crawl([
    { url: 'https://x.test/', internalLinks: ['https://x.test/moved'] },
    { url: 'https://x.test/moved', status: 301 },
  ]);
  assert.ok(!ruleFired(r, 'broken-internal-link'));
});

/* ---------------- Insecure HTTP links ---------------- */

test('an http link out of an https page is insecure', () => {
  const r = crawl([{ url: 'https://x.test/', externalLinks: ['http://other.test/a'] }]);
  assert.ok(ruleFired(r, 'insecure-http-link'));
});

test('an http link on an http site is the site protocol, not a per-page fault', () => {
  const r = crawl([{ url: 'http://x.test/', externalLinks: ['http://other.test/a'] }]);
  assert.ok(!ruleFired(r, 'insecure-http-link'));
});

test('https links out of an https page are fine', () => {
  const r = crawl([
    { url: 'https://x.test/', internalLinks: ['https://x.test/a'], externalLinks: ['https://o.test/'] },
    { url: 'https://x.test/a' },
  ]);
  assert.ok(!ruleFired(r, 'insecure-http-link'));
});

/* ---------------- URL hygiene ---------------- */

test('an underscore in the path is reported', () => {
  assert.ok(ruleFired(crawl([{ url: 'https://x.test/my_page' }]), 'url-underscore'));
});

test('an underscore in the query string is not', () => {
  // Ids and signed tokens routinely carry underscores; flagging those would put
  // a notice on every faceted listing on the site.
  assert.ok(!ruleFired(crawl([{ url: 'https://x.test/p?id_currency=1' }]), 'url-underscore'));
});

/* ---------------- Nofollow on internal links ---------------- */

test('a nofollow link to a page the sitemap asks to index is reported', () => {
  const r = withSitemap(
    [{ url: 'https://x.test/', nofollowInternal: ['https://x.test/a'] }, { url: 'https://x.test/a' }],
    ['https://x.test/a']
  );
  assert.ok(ruleFired(r, 'nofollow-internal-link'));
});

test('a nofollow link to a page outside the sitemap is deliberate, not a fault', () => {
  // Baskets, logins and filters are nofollowed on purpose. Reporting those is
  // reporting somebody's decisions back at them.
  const r = withSitemap(
    [{ url: 'https://x.test/', nofollowInternal: ['https://x.test/basket'] }, { url: 'https://x.test/basket' }],
    ['https://x.test/']
  );
  assert.ok(!ruleFired(r, 'nofollow-internal-link'));
});

test('with no sitemap read, nofollow links are not judged at all', () => {
  const r = crawl([{ url: 'https://x.test/', nofollowInternal: ['https://x.test/a'] }]);
  assert.ok(!ruleFired(r, 'nofollow-internal-link'));
});

test('a page with no nofollow links is quiet', () => {
  assert.ok(!ruleFired(crawl([{ url: 'https://x.test/' }]), 'nofollow-internal-link'));
});

/* ---------------- Redirects ---------------- */

test('a 302 on the way in is a temporary redirect', () => {
  const r = crawl([
    { url: 'https://x.test/final', redirectChain: [{ url: 'https://x.test/old', status: 302 }] },
  ]);
  assert.ok(ruleFired(r, 'temporary-redirect'));
});

test('a single 301 is correct and reported as neither fault', () => {
  const r = crawl([
    { url: 'https://x.test/final', redirectChain: [{ url: 'https://x.test/old', status: 301 }] },
  ]);
  assert.ok(!ruleFired(r, 'temporary-redirect'));
  assert.ok(!ruleFired(r, 'redirect-chain'));
});

test('two hops is a chain even when every hop is a 301', () => {
  const r = crawl([
    {
      url: 'https://x.test/final',
      redirectChain: [
        { url: 'https://x.test/a', status: 301 },
        { url: 'https://x.test/b', status: 301 },
      ],
    },
  ]);
  assert.ok(ruleFired(r, 'redirect-chain'));
});

test('a page reached directly has neither redirect fault', () => {
  const r = crawl([{ url: 'https://x.test/' }]);
  assert.ok(!ruleFired(r, 'temporary-redirect'));
  assert.ok(!ruleFired(r, 'redirect-chain'));
});

/* ---------------- Hreflang return tags ---------------- */

const withAlts = (url, alts) => ({
  url,
  seo: [],
  seoMeta: { title: '', description: '', h1: '', hreflang: alts },
});

test('a one-sided hreflang pairing is reported', () => {
  const r = crawl([
    withAlts('https://x.test/en', [{ lang: 'fr', href: 'https://x.test/fr' }]),
    withAlts('https://x.test/fr', []), // never points back
  ]);
  assert.ok(ruleFired(r, 'hreflang-no-return'));
});

test('a mutual pairing is not', () => {
  const r = crawl([
    withAlts('https://x.test/en', [{ lang: 'fr', href: 'https://x.test/fr' }]),
    withAlts('https://x.test/fr', [{ lang: 'en', href: 'https://x.test/en' }]),
  ]);
  assert.ok(!ruleFired(r, 'hreflang-no-return'));
});

test('a translation the crawl never fetched is unknown, not missing', () => {
  // Its tags were never read, so claiming it fails to point back would be a
  // finding invented out of an absence.
  const r = crawl([withAlts('https://x.test/en', [{ lang: 'fr', href: 'https://other.test/fr' }])]);
  assert.ok(!ruleFired(r, 'hreflang-no-return'));
});

/* ---------------- Noindex suppresses the rest ---------------- */

const noindexPage = (extra = []) => ({
  url: 'https://x.test/hidden',
  seo: [
    { id: 'noindex', detail: 'Page is marked noindex' },
    { id: 'missing-title', detail: 'Page has no <title>' },
    ...extra,
  ],
  seoMeta: { title: 'Shared', description: 'Shared', h1: 'Shared', hreflang: [] },
});

test('a noindex page the sitemap lists reports the contradiction and nothing else', () => {
  const keys = seoKeys(withSitemap([noindexPage()], ['https://x.test/hidden']));
  assert.deepEqual(keys, ['noindex']);
});

test('a noindex page kept out of the sitemap is silent', () => {
  // The site hid the page and did not ask for it to be indexed. That is
  // consistent, and calling it critical says the fix is the fault.
  assert.deepEqual(seoKeys(withSitemap([noindexPage()], ['https://x.test/other'])), []);
});

test('with no sitemap read, a noindex page is not judged', () => {
  assert.deepEqual(seoKeys(crawl([noindexPage()])), []);
});

test('a noindex page is not counted as a duplicate of anything', () => {
  const r = crawl([
    noindexPage(),
    { url: 'https://x.test/a', seo: [], seoMeta: { title: 'Shared', description: 'Shared', h1: 'Shared', hreflang: [] } },
    { url: 'https://x.test/b', seo: [], seoMeta: { title: 'Shared', description: 'Shared', h1: 'Shared', hreflang: [] } },
  ]);
  const dupes = atomicIssues(r).filter((i) => i.key.includes('duplicate-title'));
  // /a and /b still clash with each other; the hidden page takes no part.
  assert.equal(dupes.length, 2);
  assert.ok(!dupes.some((i) => i.url.includes('hidden')));
});

test('two noindex pages sharing a title are not a duplicate pair', () => {
  const r = crawl([
    { ...noindexPage(), url: 'https://x.test/h1' },
    { ...noindexPage(), url: 'https://x.test/h2' },
  ]);
  assert.ok(!ruleFired(r, 'duplicate-title'));
});

/* ---------------- sitemap.xml against reality ---------------- */

/** A crawl that also read a sitemap. `startUrl` is reachable by definition. */
const withSitemap = (pages, sitemapUrls) => ({
  ...crawl(pages),
  startUrl: 'https://x.test/',
  sitemapUrls,
});

test('a sitemap page nothing links to is orphaned', () => {
  const r = withSitemap(
    [
      { url: 'https://x.test/', internalLinks: [] },
      { url: 'https://x.test/lonely' },
    ],
    ['https://x.test/', 'https://x.test/lonely']
  );
  assert.ok(ruleFired(r, 'orphan-page'));
});

test('a sitemap page something links to is not', () => {
  const r = withSitemap(
    [
      { url: 'https://x.test/', internalLinks: ['https://x.test/linked'] },
      { url: 'https://x.test/linked' },
    ],
    ['https://x.test/', 'https://x.test/linked']
  );
  assert.ok(!ruleFired(r, 'orphan-page'));
});

test('the entry page is reachable by definition, never orphaned', () => {
  const r = withSitemap([{ url: 'https://x.test/', internalLinks: [] }], ['https://x.test/']);
  assert.ok(!ruleFired(r, 'orphan-page'));
});

test('a sitemap entry the crawl never reached is not judged', () => {
  // It may well be linked from a page beyond the page budget. Calling it
  // orphaned would be a finding about the budget, not about the site.
  const r = withSitemap([{ url: 'https://x.test/' }], ['https://x.test/', 'https://x.test/unseen']);
  assert.ok(!ruleFired(r, 'orphan-page'));
  assert.ok(!ruleFired(r, 'sitemap-bad-url'));
});

test('a sitemap URL that errors is a wrong URL in the sitemap', () => {
  const r = withSitemap(
    [
      { url: 'https://x.test/', internalLinks: ['https://x.test/gone'] },
      { url: 'https://x.test/gone', status: 404, ok: false },
    ],
    ['https://x.test/gone']
  );
  assert.ok(ruleFired(r, 'sitemap-bad-url'));
});

test('a sitemap URL that redirects is too', () => {
  const r = withSitemap(
    [
      { url: 'https://x.test/', internalLinks: ['https://x.test/moved'] },
      { url: 'https://x.test/moved', redirectChain: [{ url: 'https://x.test/old', status: 301 }] },
    ],
    ['https://x.test/moved']
  );
  assert.ok(ruleFired(r, 'sitemap-bad-url'));
});

test('a noindex URL in the sitemap is reported by the noindex rule, not twice', () => {
  const r = withSitemap(
    [
      { url: 'https://x.test/', internalLinks: ['https://x.test/hidden'] },
      {
        url: 'https://x.test/hidden',
        seo: [{ id: 'noindex', detail: 'Page is marked noindex' }],
        seoMeta: { title: '', description: '', h1: '', hreflang: [] },
      },
    ],
    ['https://x.test/hidden']
  );
  // One contradiction, one row: `noindex` owns it and carries advice written
  // for it. sitemap-bad-url keeps the cases it alone can see — errors and
  // redirects.
  assert.ok(ruleFired(r, 'noindex'));
  assert.ok(!ruleFired(r, 'sitemap-bad-url'));
});

test('a healthy sitemap raises neither check', () => {
  const r = withSitemap(
    [
      { url: 'https://x.test/', internalLinks: ['https://x.test/a'] },
      { url: 'https://x.test/a' },
    ],
    ['https://x.test/', 'https://x.test/a']
  );
  assert.ok(!ruleFired(r, 'orphan-page'));
  assert.ok(!ruleFired(r, 'sitemap-bad-url'));
});

test('no sitemap read means neither check speaks', () => {
  // `null` is "never read", not "declares nothing" — comparing against an empty
  // list would report every page on the site as orphaned.
  const r = { ...crawl([{ url: 'https://x.test/lonely' }]), startUrl: 'https://x.test/', sitemapUrls: null };
  assert.ok(!ruleFired(r, 'orphan-page'));
  assert.ok(!ruleFired(r, 'sitemap-bad-url'));
});

/* ---------------- Keys are stable across runs ---------------- */

test('the same fault in two runs carries the same key', () => {
  const build = () =>
    crawl([
      { url: 'https://x.test/my_page', internalLinks: ['https://x.test/gone'] },
      { url: 'https://x.test/gone', status: 404, ok: false },
    ]);
  // Versioning compares runs by key, so an unchanged fault must not read as
  // "one fixed, one new" simply because the crawl ran again.
  assert.deepEqual(seoKeys(build()).sort(), seoKeys(build()).sort());
});
