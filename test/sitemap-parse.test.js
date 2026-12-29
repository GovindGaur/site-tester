// Reading <loc> out of a sitemap.
//
// This file exists because of a bug it would have caught. The first version
// matched `<loc>\s*([^<\s]+)\s*</loc>`, which stops dead at the `<` of
// `<![CDATA[`. The site this was built against wraps every URL in CDATA — as
// PrestaShop, Magento and several WordPress plugins do — so the crawl recorded
// zero sitemap URLs, and all three rules built on that data (orphan-page,
// sitemap-bad-url, and the sitemap gate on noindex/nofollow) silently found
// nothing on a site with a perfectly good sitemap.
//
// Nothing about that was visible: no error, no empty-state, just an absence.
// The regex is asserted directly here because it is the whole of the parsing.

import test from 'node:test';
import assert from 'node:assert/strict';

/** Kept byte-identical to the one in lib/tester.js readSitemap(). */
const LOC_RE = /<loc>\s*(?:<!\[CDATA\[\s*)?([^<\s\]]+)\s*(?:\]\]>)?\s*<\/loc>/gi;

const locs = (xml) => [...xml.matchAll(new RegExp(LOC_RE.source, 'gi'))].map((m) => m[1]);

test('a CDATA-wrapped URL is read', () => {
  // The shape the real site serves.
  assert.deepEqual(locs('<loc><![CDATA[https://x.test/a]]></loc>'), ['https://x.test/a']);
});

test('a plain URL is read', () => {
  assert.deepEqual(locs('<loc>https://x.test/b</loc>'), ['https://x.test/b']);
});

test('whitespace around either form is ignored', () => {
  assert.deepEqual(locs('<loc>  https://x.test/c  </loc>'), ['https://x.test/c']);
  assert.deepEqual(locs('<loc>  <![CDATA[ https://x.test/d ]]>  </loc>'), ['https://x.test/d']);
});

test('the two forms can be mixed in one file', () => {
  assert.deepEqual(locs('<loc><![CDATA[https://x.test/e]]></loc><loc>https://x.test/f</loc>'), [
    'https://x.test/e',
    'https://x.test/f',
  ]);
});

test('a real sitemapindex yields its child sitemaps', () => {
  const xml =
    '<?xml version="1.0" encoding="UTF-8"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
    '<sitemap><loc><![CDATA[https://x.test/gb/sitemap/product.xml]]></loc></sitemap>' +
    '<sitemap><loc><![CDATA[https://x.test/gb/sitemap/cms.xml]]></loc></sitemap>' +
    '</sitemapindex>';
  assert.deepEqual(locs(xml), [
    'https://x.test/gb/sitemap/product.xml',
    'https://x.test/gb/sitemap/cms.xml',
  ]);
  // The wrapper is what distinguishes a list of sitemaps from a list of pages.
  assert.ok(/<sitemapindex[\s>]/i.test(xml));
});

test('a urlset is not mistaken for an index', () => {
  const xml =
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
    '<url><loc>https://x.test/a</loc><lastmod>2026-01-01</lastmod></url>' +
    '</urlset>';
  assert.equal(/<sitemapindex[\s>]/i.test(xml), false);
  assert.deepEqual(locs(xml), ['https://x.test/a']);
});

test('sibling tags are not swallowed', () => {
  // lastmod/changefreq sit beside <loc> and must not end up in the URL list.
  const xml = '<url><loc>https://x.test/a</loc><changefreq>daily</changefreq><priority>0.8</priority></url>';
  assert.deepEqual(locs(xml), ['https://x.test/a']);
});

test('an empty loc yields nothing rather than an empty string', () => {
  assert.deepEqual(locs('<loc></loc><loc><![CDATA[]]></loc>'), []);
});
