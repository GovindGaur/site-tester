// The site-wide SEO checks: duplicate titles, descriptions and H1s.
//
// These are the only SEO rules raised from outside the page audit, because a
// title is only a duplicate relative to another page. That makes them the ones
// most likely to break quietly — they depend on seoMeta surviving the crawl and
// on the key staying stable when the shared text is reworded — so they get their
// own file rather than a line in issues.test.js.

import test from 'node:test';
import assert from 'node:assert/strict';
import { atomicIssues } from '../lib/issues.js';

// `seo: []` is what says the SEO pass actually ran on this page; without it the
// duplicate checks correctly ignore the page.
const page = (url, meta) => ({ url, ok: true, seo: [], seoMeta: meta });

const seoIssues = (pages, rule) =>
  atomicIssues({ pages }).filter((i) => i.type === 'SEO' && i.key.endsWith('|' + rule));

test('two pages sharing a title are both reported', () => {
  const found = seoIssues(
    [
      page('https://x.test/a', { title: 'Chesterfield Sofas', description: 'One', h1: 'A' }),
      page('https://x.test/b', { title: 'Chesterfield Sofas', description: 'Two', h1: 'B' }),
    ],
    'duplicate-title'
  );

  assert.deepEqual(found.map((i) => i.url).sort(), ['https://x.test/a', 'https://x.test/b']);
  // The detail names the other page, so the row is actionable without opening it.
  assert.match(found[0].detail, /Title "Chesterfield Sofas" is also used on 1 other page: https:\/\/x\.test\/b/);
});

test('each page in a clash is its own issue, so fixing one reads as one fixed', () => {
  const three = [
    page('https://x.test/a', { title: 'Same', h1: 'A' }),
    page('https://x.test/b', { title: 'Same', h1: 'B' }),
    page('https://x.test/c', { title: 'Same', h1: 'C' }),
  ];
  assert.equal(seoIssues(three, 'duplicate-title').length, 3);

  // One page corrected: the other two are still outstanding under their
  // original keys, rather than the whole group vanishing.
  const fixed = [...three];
  fixed[0] = page('https://x.test/a', { title: 'Its own title', h1: 'A' });
  const after = seoIssues(fixed, 'duplicate-title');
  assert.deepEqual(after.map((i) => i.url).sort(), ['https://x.test/b', 'https://x.test/c']);
});

test('rewording a shared title to another shared title is not a fix', () => {
  const keys = (title) =>
    seoIssues(
      [page('https://x.test/a', { title, h1: 'A' }), page('https://x.test/b', { title, h1: 'B' })],
      'duplicate-title'
    ).map((i) => i.key);

  assert.deepEqual(keys('Sofas'), keys('Armchairs'), 'the key is the page, never the shared text');
});

test('case and spacing are not what anyone means by a different title', () => {
  const found = seoIssues(
    [
      page('https://x.test/a', { title: 'Chesterfield  Sofas' }),
      page('https://x.test/b', { title: 'chesterfield sofas' }),
    ],
    'duplicate-title'
  );
  assert.equal(found.length, 2);
});

test('a unique title is not reported', () => {
  const found = seoIssues(
    [page('https://x.test/a', { title: 'Sofas' }), page('https://x.test/b', { title: 'Armchairs' })],
    'duplicate-title'
  );
  assert.deepEqual(found, []);
});

// Missing values have their own rules (missing-title, missing-meta-description).
// Counting them here would raise a second issue for the same empty field and
// claim every untitled page duplicates every other one.
test('pages with no title are left to the missing-title check', () => {
  const pages = [
    page('https://x.test/a', { title: '', description: null, h1: '' }),
    page('https://x.test/b', { title: '   ', description: '', h1: '' }),
  ];
  assert.deepEqual(seoIssues(pages, 'duplicate-title'), []);
  assert.deepEqual(seoIssues(pages, 'duplicate-description'), []);
  assert.deepEqual(seoIssues(pages, 'duplicate-h1'), []);
});

test('descriptions are checked the same way as titles', () => {
  const pages = [
    page('https://x.test/a', { title: 'A', description: 'Same copy', h1: 'Welcome' }),
    page('https://x.test/b', { title: 'B', description: 'Same copy', h1: 'Welcome' }),
  ];
  assert.equal(seoIssues(pages, 'duplicate-description').length, 2);
  // A shared H1 across pages used to be a third duplicate check. It was dropped
  // to keep this tab to the checks Semrush's Site Audit reports.
  assert.deepEqual(seoIssues(pages, 'duplicate-h1'), []);
});

// Runs crawled before the H1 text was stored have seoMeta without it. Those must
// degrade to "no duplicates found" rather than treating every page as sharing
// the same empty H1.
test('an older run with no stored H1 text reports no H1 duplicates', () => {
  const pages = [
    page('https://x.test/a', { title: 'A', description: 'One', h1Count: 1 }),
    page('https://x.test/b', { title: 'B', description: 'Two', h1Count: 1 }),
  ];
  assert.deepEqual(seoIssues(pages, 'duplicate-h1'), []);
});

test('a page the SEO pass never audited is not compared', () => {
  const pages = [
    page('https://x.test/a', { title: 'Same' }),
    { url: 'https://x.test/b', ok: true, seoMeta: { title: 'Same' } }, // seo == null
  ];
  assert.deepEqual(seoIssues(pages, 'duplicate-title'), []);
});

test('the clash detail lists a few of the other pages and counts the rest', () => {
  const pages = ['a', 'b', 'c', 'd', 'e', 'f'].map((s) =>
    page(`https://x.test/${s}`, { title: 'Shop' })
  );
  const found = seoIssues(pages, 'duplicate-title');
  assert.equal(found.length, 6);
  assert.match(found[0].detail, /is also used on 5 other pages: .+ and 2 more$/);
});
