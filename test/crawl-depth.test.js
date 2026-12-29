// Crawl depth — the "3 clicks from the homepage" number on the Crawled Pages
// table.
//
// Nothing records it during the crawl. It is a distance in the link graph the
// crawl *does* record, worked out after the fact, which is what lets runs
// already in the database show it. That derivation is the whole feature, so
// this file is most of its guarantee.
//
// The cases that matter are the ones where a wrong answer still looks like a
// number: a page reachable two ways must report the shorter route, a site's own
// navigation must not send the walk round in circles, and a page nothing links
// to must come back unknown rather than 0 — an entry page and an orphan are not
// the same thing, and depth 0 says they are.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { crawlDepths, pageKey, samePage } from '../lib/crawlgraph.js';

const HOME = 'https://x.test/';
/** A crawled page as the tester stores it — only the two fields the walk reads. */
const page = (url, ...internalLinks) => ({ url, internalLinks });

/** Depth keyed by URL rather than by pageKey, so the assertions read like the
 *  table does. Undefined means the walk never reached the page. */
const depthsFor = (pages, startUrl = HOME) => {
  const map = crawlDepths(pages, startUrl);
  return Object.fromEntries(pages.map((p) => [p.url, map.get(pageKey(p.url))]));
};

/* ---------------- The distance itself ---------------- */

test('the entry page is zero clicks from itself', () => {
  const d = depthsFor([page(HOME, HOME + 'sofas')]);
  assert.equal(d[HOME], 0);
});

test('a page linked from the entry page is one click, and the chain counts up', () => {
  const d = depthsFor([
    page(HOME, HOME + 'sofas'),
    page(HOME + 'sofas', HOME + 'sofas/chesterfield'),
    page(HOME + 'sofas/chesterfield', HOME + 'sofas/chesterfield/corner'),
    page(HOME + 'sofas/chesterfield/corner'),
  ]);
  assert.equal(d[HOME + 'sofas'], 1);
  assert.equal(d[HOME + 'sofas/chesterfield'], 2);
  assert.equal(d[HOME + 'sofas/chesterfield/corner'], 3);
});

test('a page reachable two ways reports the shorter route', () => {
  // Reachable at 3 clicks down the category chain, and at 1 from a homepage
  // banner. A reader asking "how buried is this?" means the 1.
  const d = depthsFor([
    page(HOME, HOME + 'sofas', HOME + 'offers'),
    page(HOME + 'sofas', HOME + 'chesterfield'),
    page(HOME + 'chesterfield', HOME + 'offers'),
    page(HOME + 'offers'),
  ]);
  assert.equal(d[HOME + 'offers'], 1);
});

test('the order pages were crawled in does not change the answer', () => {
  const pages = [
    page(HOME, HOME + 'a'),
    page(HOME + 'a', HOME + 'b'),
    page(HOME + 'b'),
  ];
  assert.deepEqual(depthsFor(pages), depthsFor([...pages].reverse()));
});

/* ---------------- Where a naive walk goes wrong ---------------- */

test('a navigation that links back to every page does not loop forever', () => {
  // Every page links to every other, which is what a site-wide header nav is.
  const urls = [HOME, HOME + 'a', HOME + 'b', HOME + 'c'];
  const pages = urls.map((u) => page(u, ...urls));
  const d = depthsFor(pages);
  assert.equal(d[HOME], 0);
  for (const u of urls.slice(1)) assert.equal(d[u], 1);
});

test('a page nothing links to is unknown, not zero', () => {
  // Reached by the sitemap or by a link the crawler could not see. Reporting 0
  // would file an orphan alongside the homepage.
  const d = depthsFor([page(HOME, HOME + 'a'), page(HOME + 'a'), page(HOME + 'orphan')]);
  assert.equal(d[HOME + 'orphan'], undefined);
  assert.equal(d[HOME + 'a'], 1);
});

test('links to pages that were never crawled are not walked through', () => {
  // `/deep` is linked only from `/uncrawled`, which has no row in the table and
  // therefore no recorded links. Depth cannot be routed through a page nobody
  // visited — and this is exactly the case that reads one click too deep.
  const d = depthsFor([
    page(HOME, HOME + 'uncrawled'),
    page(HOME + 'deep'),
  ]);
  assert.equal(d[HOME + 'deep'], undefined);
});

test('a page linking to itself is still the depth it was reached at', () => {
  const d = depthsFor([page(HOME, HOME + 'a'), page(HOME + 'a', HOME + 'a')]);
  assert.equal(d[HOME + 'a'], 1);
});

/* ---------------- Same page, different spelling ---------------- */

test('a trailing slash, a hash and the bare path are one page', () => {
  // The nav writes `/contact-us/`, the crawler stored `/contact-us`, and a
  // "back to top" link adds `#top`. Three spellings, one page: if they did not
  // agree here the page would be crawled at depth 1 and reported unknown.
  const d = depthsFor([
    page(HOME, HOME + 'contact-us/', HOME + 'about#top'),
    page(HOME + 'contact-us'),
    page(HOME + 'about'),
  ]);
  assert.equal(d[HOME + 'contact-us'], 1);
  assert.equal(d[HOME + 'about'], 1);
  assert.ok(samePage(HOME + 'contact-us/', HOME + 'contact-us'));
});

test('the walk starts from where the crawl landed when the start URL redirected', () => {
  // The site was saved as `http://x.test`, the crawl arrived at `https://x.test/`,
  // and the entry URL is nowhere in the stored pages. Without the fallback every
  // row on such a run comes back unknown.
  const d = depthsFor([page(HOME, HOME + 'a'), page(HOME + 'a')], 'http://x.test');
  assert.equal(d[HOME], 0);
  assert.equal(d[HOME + 'a'], 1);
});

/* ---------------- Nothing to walk ---------------- */

test('an empty or missing crawl is an empty map, not a crash', () => {
  assert.equal(crawlDepths([], HOME).size, 0);
  assert.equal(crawlDepths(null, HOME).size, 0);
  assert.equal(crawlDepths(undefined, undefined).size, 0);
});

test('pages with no links at all are still placed', () => {
  const d = depthsFor([{ url: HOME }, { url: HOME + 'a' }]);
  assert.equal(d[HOME], 0);
  assert.equal(d[HOME + 'a'], undefined);
});

/* ---------------- The seam ---------------- */

// The walk can be perfect and the column still empty: the route has to put the
// number in its response. That projection is a single line in server.js with no
// test of its own, and lib/tester.js has shipped exactly that bug before — a
// field computed correctly and never handed out (see seo-meta-projection).
test('the crawled-pages route actually sends the depth it computes', () => {
  const src = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
  assert.match(src, /const depths = crawlDepths\(/);
  assert.match(src, /depth: depths\.get\(pageKey\(p\.url\)\) \?\? null/);
  // `?? null`, never `|| null`: the entry page's depth is 0, and `||` would
  // report the homepage as unknown on every run.
  assert.doesNotMatch(src, /depth: depths\.get\(pageKey\(p\.url\)\) \|\| null/);
});
