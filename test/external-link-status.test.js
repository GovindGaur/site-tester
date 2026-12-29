// Which external-link statuses count as broken.
//
// This file exists because of a false positive it would have caught. Every
// non-2xx answer was reported as "Broken external link", so three Trustpilot
// review links on a real site came back as faults. They were not broken — they
// answered 403 because Cloudflare will not let an automated client past its
// JavaScript challenge. Measured at the time: 403 to the crawler, and 403 again
// to curl carrying a full Chrome User-Agent. The same links open fine for a
// person.
//
// That matters beyond the noise: the workbook goes to clients, and it was
// telling them their site had broken links when the refusal belonged to a third
// party they do not control.
//
// The balance these tests hold: a refusal is not a fault, and a 404 still is.

import test from 'node:test';
import assert from 'node:assert/strict';
import { atomicIssues } from '../lib/issues.js';
import { collectIssues } from '../lib/report.js';

const withLinks = (externalLinks) =>
  atomicIssues({
    pages: [{ url: 'https://x.test/', ok: true, status: 200, seo: [], seoMeta: null, internalLinks: [], externalLinks: [] }],
    externalLinks,
  }).filter((i) => i.type === 'Broken external link');

const link = (status, url = 'https://other.test/a') => ({ url, status, ok: false, foundOn: ['https://x.test/'] });

/* ---------------- Refusals are not breakage ---------------- */

test('a 403 is the server refusing us, not a broken link', () => {
  assert.deepEqual(withLinks([link(403)]), []);
});

test('a 401 needs a login — the link is still there', () => {
  assert.deepEqual(withLinks([link(401)]), []);
});

test('a 429 means we asked too fast', () => {
  assert.deepEqual(withLinks([link(429)]), []);
});

test("a 999 is LinkedIn's non-standard refusal", () => {
  assert.deepEqual(withLinks([link(999)]), []);
});

/* ---------------- Genuine breakage still reported ---------------- */

test('a 404 is still a broken link', () => {
  assert.equal(withLinks([link(404)]).length, 1);
});

test('a 410 is still a broken link', () => {
  assert.equal(withLinks([link(410)]).length, 1);
});

test('a 500 is still a broken link', () => {
  assert.equal(withLinks([link(500)]).length, 1);
});

test('a connection failure is still a broken link', () => {
  // No status at all — DNS failure, refused connection, timeout.
  assert.equal(
    withLinks([{ url: 'https://other.test/a', status: null, ok: false, error: 'getaddrinfo ENOTFOUND', foundOn: [] }]).length,
    1
  );
});

test('a working link is not reported', () => {
  assert.deepEqual(withLinks([{ url: 'https://other.test/a', status: 200, ok: true, foundOn: [] }]), []);
});

/* ---------------- Mixed, and keyed stably ---------------- */

test('a refused link beside a broken one leaves only the broken one', () => {
  const out = withLinks([link(403, 'https://blocked.test/a'), link(404, 'https://gone.test/b')]);
  assert.equal(out.length, 1);
  assert.equal(out[0].url, 'https://gone.test/b');
});

/* ---------------- The same rule inside the SEO tab ----------------
   A refusal must not become an SEO issue either. `broken-internal-link` and
   `sitemap-bad-url` both read a status, and both used to call 403 breakage —
   which on a /login or /my-account page is the page working as intended. */

const P = (o) => ({
  ok: true,
  status: 200,
  seo: [],
  seoMeta: null,
  internalLinks: [],
  externalLinks: [],
  nofollowInternal: [],
  redirectChain: [],
  ...o,
});

/** A site whose sitemap lists /guarded, and whose home page links to it. */
const seoFor = (targetStatus) =>
  atomicIssues({
    startUrl: 'https://x.test/',
    sitemapUrls: ['https://x.test/guarded'],
    pages: [
      P({ url: 'https://x.test/', internalLinks: ['https://x.test/guarded'] }),
      P({ url: 'https://x.test/guarded', status: targetStatus, ok: false }),
    ],
  })
    .filter((i) => i.type === 'SEO')
    .map((i) => i.key.split('|').slice(-1)[0]);

for (const status of [401, 403, 429, 999]) {
  test(`a ${status} target raises no SEO issue`, () => {
    assert.deepEqual(seoFor(status), []);
  });
}

for (const status of [404, 410, 500]) {
  test(`a ${status} target is still a broken internal link and a bad sitemap URL`, () => {
    const out = seoFor(status);
    assert.ok(out.includes('broken-internal-link'), `expected broken-internal-link, got ${out}`);
    assert.ok(out.includes('sitemap-bad-url'), `expected sitemap-bad-url, got ${out}`);
  });
}

test('the same broken link keeps its key across runs', () => {
  // Versioning diffs on the key, so an unchanged fault must not read as one
  // fixed and one new simply because the crawl ran again.
  const a = withLinks([link(404)]);
  const b = withLinks([link(404)]);
  assert.deepEqual(a.map((i) => i.key), b.map((i) => i.key));
});

/* ---------------- The workbook's Issues sheet agrees ---------------- */

// The Issues sheet (Excel and Google Sheets) is built by collectIssues, which
// still listed a 403 as a broken link after atomicIssues stopped raising one.
// Once the dashboard counted run_issues, the two disagreed on the same run.
test("the workbook's Issues sheet drops a refusal but keeps a 404", () => {
  const out = collectIssues([], [], [link(403, 'https://blocked.test/a'), link(999), link(404, 'https://gone.test/b')]);
  assert.deepEqual(out.map((i) => i.url), ['https://gone.test/b']);
});
