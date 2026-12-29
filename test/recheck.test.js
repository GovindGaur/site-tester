// Re-auditing one page: what the comparison is allowed to claim.
//
// The dangerous direction is only one. Missing a fix costs somebody a second
// click; reporting a fix that nobody verified is the tool lying about their
// site, and it is the easy mistake to make here — a single page cannot raise a
// duplicate-title, so the naive "it did not come back, so it is gone" reads
// every cross-page check as fixed the moment the button is pressed.
//
// So the stored issues in these tests are not hand-written. They come out of
// atomicIssues() against a whole fake run, exactly as a real run's do, and the
// recheck is then asked about one page of it. Hand-built keys would let a wrong
// key format pass here and fail in production, and — worse — would not
// reproduce the cross-page rules at all, which are the ones worth guarding.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { atomicIssues } from '../lib/issues.js';
import { compareRecheck } from '../lib/recheck.js';

const A = 'https://x.test/a';
const B = 'https://x.test/b';

/** A crawled page record, shaped as lib/tester.js stores one. `seo: []` means
 *  audited and clean — which is not the same as `null`, never audited. */
const page = (url, extra = {}) => ({
  url,
  status: 200,
  ok: true,
  loadMs: 500,
  title: 'A page',
  error: null,
  jsErrors: [],
  brokenImages: [],
  internalLinks: [],
  externalLinks: [],
  nofollowInternal: [],
  redirectChain: [],
  imageCount: 0,
  a11y: null,
  seo: [],
  seoMeta: { title: 'A page', description: 'A description', h1: 'A page', h1Count: 1 },
  ...extra,
});

/** A whole run, as the crawler hands it over. */
const run = (pages, extra = {}) => ({
  startUrl: pages[0] ? pages[0].url : A,
  mode: 'full',
  pages,
  functionality: [],
  externalLinks: [],
  mobile: [],
  tls: null,
  sitemapUrls: null,
  ...extra,
});

/** The run's stored issues for one page — what /api/runs/:id/page/recheck reads
 *  out of the database and hands to compareRecheck. */
const storedIssuesFor = (results, url) => atomicIssues(results).filter((i) => i.url === url);

const ids = (list) => list.map((i) => i.key.split('|').pop()).sort();

/* ---------------- What a recheck may call fixed ---------------- */

test('a page-level check that no longer fires is reported fixed', () => {
  const before = page(A, { seo: [{ id: 'missing-description', detail: 'No meta description' }] });
  const results = run([before]);
  const after = page(A);

  const out = compareRecheck({
    stored: before,
    fresh: after,
    issues: storedIssuesFor(results, A),
    mode: 'full',
  });

  assert.deepEqual(ids(out.fixed), ['missing-description']);
  assert.deepEqual(out.stillOpen, []);
  assert.deepEqual(out.notRechecked, []);
});

test('a page-level check that still fires is still open, not fixed', () => {
  const before = page(A, { seo: [{ id: 'missing-description', detail: 'No meta description' }] });
  const after = page(A, { seo: [{ id: 'missing-description', detail: 'No meta description' }] });

  const out = compareRecheck({
    stored: before,
    fresh: after,
    issues: storedIssuesFor(run([before]), A),
    mode: 'full',
  });

  assert.deepEqual(out.fixed, []);
  assert.deepEqual(ids(out.stillOpen), ['missing-description']);
});

test('a page that now loads clears the load failure', () => {
  const before = page(A, { ok: false, status: 500, seo: null, seoMeta: null });
  const after = page(A);

  const out = compareRecheck({
    stored: before,
    fresh: after,
    issues: storedIssuesFor(run([before]), A),
    mode: 'full',
  });

  assert.equal(out.fixed.length, 1);
  assert.equal(out.fixed[0].type, 'Page failed to load');
  assert.deepEqual(out.notRechecked, []);
});

/* ---------------- What it must never call fixed ----------------
 *
 * Each of these is a check the crawl could only make because it had the other
 * pages. One page on its own cannot re-run any of them, and the whole design of
 * compareRecheck is that they come back as "not re-checked" without anybody
 * having to remember to list them. */

test('a duplicate title is not re-checked — one page cannot duplicate itself', () => {
  // Two pages sharing a title. The run raises duplicate-title on both; the
  // recheck of one of them sees a page with a perfectly good title.
  const a = page(A);
  const b = page(B);
  const stored = storedIssuesFor(run([a, b]), A);
  assert.deepEqual(ids(stored), ['duplicate-description', 'duplicate-title'], 'fixture should trip both duplicate rules');

  const out = compareRecheck({ stored: a, fresh: page(A), issues: stored, mode: 'full' });

  assert.deepEqual(out.fixed, [], 'nothing was verified, so nothing may be claimed');
  assert.deepEqual(ids(out.notRechecked), ['duplicate-description', 'duplicate-title']);
});

test('a broken internal link is not re-checked — the fault is at the other end', () => {
  const a = page(A, { internalLinks: [B] });
  const b = page(B, { status: 404, ok: false, seo: null, seoMeta: null });
  const stored = storedIssuesFor(run([a, b]), A);
  assert.ok(ids(stored).includes('broken-internal-link'), 'fixture should trip the broken link rule');

  // The fresh visit still links to /b. Nothing fetched /b, so nothing knows
  // whether it is still a 404.
  const out = compareRecheck({ stored: a, fresh: page(A, { internalLinks: [B] }), issues: stored, mode: 'full' });

  assert.equal(ids(out.fixed).includes('broken-internal-link'), false);
  assert.ok(ids(out.notRechecked).includes('broken-internal-link'));
});

test('an orphan page is not re-checked — being unlinked is a fact about the other pages', () => {
  const a = page(A);
  const b = page(B);
  const results = run([a, b], { startUrl: B, sitemapUrls: [A, B] });
  const stored = storedIssuesFor(results, A);
  assert.ok(ids(stored).includes('orphan-page'), 'fixture should trip the orphan rule');

  const out = compareRecheck({
    stored: a,
    fresh: page(A),
    issues: stored,
    sitemapUrls: [A, B],
    mode: 'full',
  });

  assert.equal(ids(out.fixed).includes('orphan-page'), false);
  assert.ok(ids(out.notRechecked).includes('orphan-page'));
});

test('a pruned crawl verifies nothing rather than clearing everything', () => {
  // No stored record to judge against. Every issue is unverifiable, and an
  // empty `fixed` is the only honest answer.
  const stored = storedIssuesFor(run([page(A, { seo: [{ id: 'missing-description', detail: 'x' }] })]), A);
  const out = compareRecheck({ stored: null, fresh: page(A), issues: stored, mode: 'full' });

  assert.deepEqual(out.fixed, []);
  assert.deepEqual(out.stillOpen, []);
  assert.equal(out.notRechecked.length, stored.length);
});

/* ---------------- Checks the sitemap unlocks ----------------
 *
 * These read the sitemap rather than the other pages, and the sitemap is stored
 * with the run — so passing it through turns three rules from "cannot be
 * judged" into "judged", and a client who removed a stray noindex sees it. */

test('a noindex removed since the run is reported fixed, because the sitemap came too', () => {
  const before = page(A, { seo: [{ id: 'noindex', detail: 'Page is marked noindex' }] });
  const stored = storedIssuesFor(run([before], { sitemapUrls: [A] }), A);
  assert.ok(ids(stored).includes('noindex'), 'fixture should trip the sitemap-gated noindex rule');

  const out = compareRecheck({ stored: before, fresh: page(A), issues: stored, sitemapUrls: [A], mode: 'full' });
  assert.ok(ids(out.fixed).includes('noindex'));
});

test('without the sitemap the same check is not re-checked rather than cleared', () => {
  // The run read no sitemap, so it never raised the rule in the first place —
  // and a recheck handed no sitemap must not start inventing verdicts either.
  const before = page(A, { seo: [{ id: 'noindex', detail: 'Page is marked noindex' }] });
  const stored = storedIssuesFor(run([before]), A);
  const out = compareRecheck({ stored: before, fresh: page(A), issues: stored, mode: 'full' });

  assert.deepEqual(out.fixed, []);
});

/* ---------------- What appeared since ---------------- */

test('a fault that was not there at crawl time is reported as new', () => {
  const before = page(A);
  const after = page(A, { seo: [{ id: 'missing-description', detail: 'No meta description' }] });

  const out = compareRecheck({
    stored: before,
    fresh: after,
    issues: storedIssuesFor(run([before]), A),
    mode: 'full',
  });

  assert.deepEqual(ids(out.appeared), ['missing-description']);
});

test('judging one page alone does not invent a new fault', () => {
  // `sitemap-bad-url` fires on the stored record in isolation — the page
  // redirects and the sitemap lists it — but this run's issue list does not
  // carry it. Reading that as "appeared since the run" would put a problem on
  // the row that the crawl says is not there.
  const redirecting = page(A, { redirectChain: [{ url: 'https://x.test/old', status: 301 }] });
  const out = compareRecheck({
    stored: redirecting,
    fresh: redirecting,
    issues: [], // the run raised nothing for this page
    sitemapUrls: [A],
    mode: 'full',
  });

  assert.deepEqual(out.appeared, []);
});

/* ---------------- Timings are readings, not verdicts ----------------
 *
 * Found by running the finished feature against a real page rather than by
 * thinking about it. The crawl had recorded /outlet at 841ms; the recheck of
 * that unchanged page measured 5050ms — a cold browser, an empty cache, one
 * connection opened from scratch — and reported "slow load" and "poor LCP" as
 * new since that version. Nothing about the page had changed. */

test('a slow recheck does not report a slow-load fault as new', () => {
  const before = page(A, { loadMs: 800 });
  const after = page(A, { loadMs: 5050, vitals: { lcp: 4476, lcpRating: 'poor' } });

  const out = compareRecheck({
    stored: before,
    fresh: after,
    issues: storedIssuesFor(run([before]), A),
    mode: 'full',
  });

  assert.deepEqual(out.appeared, [], 'a cold visit cannot prove the page got slower');
});

test('one fast visit does not clear a slow-load finding either', () => {
  // The same rule in the direction that flatters the site. A page that happens
  // to answer quickly once has not proved anything about how it usually loads.
  const before = page(A, { loadMs: 6000 });
  const stored = storedIssuesFor(run([before]), A);
  assert.ok(
    stored.some((i) => i.key.startsWith('slow|')),
    'fixture should trip the slow-load rule'
  );

  const out = compareRecheck({ stored: before, fresh: page(A, { loadMs: 400 }), issues: stored, mode: 'full' });

  assert.deepEqual(out.fixed, []);
  assert.deepEqual(
    out.notRechecked.map((i) => i.reason),
    ['timing']
  );
});

test('the two reasons a check goes unverified are told apart', () => {
  // The UI writes a different sentence for each — one needs a full run, the
  // other needs a fair measurement — so they must arrive distinguishable.
  const a = page(A, { loadMs: 6000 });
  const b = page(B);
  const stored = storedIssuesFor(run([a, b]), A);

  const out = compareRecheck({ stored: a, fresh: page(A, { loadMs: 6000 }), issues: stored, mode: 'full' });
  const reasons = [...new Set(out.notRechecked.map((i) => i.reason))].sort();

  assert.deepEqual(reasons, ['site-wide', 'timing']);
});

/* ---------------- Modes ---------------- */

test("a broken-links run's recheck stays inside what that mode reports", () => {
  // A links run raises link problems only. A recheck of one of its pages that
  // suddenly reported search-appearance notices would be reporting on a version
  // that never looked for them.
  const before = page(A, { seo: [{ id: 'missing-description', detail: 'No meta description' }] });
  const out = compareRecheck({ stored: before, fresh: page(A), issues: [], mode: 'links' });

  assert.deepEqual(out.appeared, []);
});

/* ---------------- The route around it ---------------- */

// compareRecheck can be right and the endpoint still wrong. These pin the three
// properties the route is responsible for, and each one is a real failure: a
// missing URL check turns the box into a fetcher for any address on request, a
// missing busy check puts a second browser on the machine mid-crawl, and a
// stray db write turns a client's numbered version into something that changes
// after it was sent.
const serverSrc = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
const recheckRoute = serverSrc.slice(
  serverSrc.indexOf("app.post('/api/runs/:id/page/recheck'"),
  serverSrc.indexOf('/* ---------------- Google Sheets export ----------------')
);

test('the recheck route exists and only visits URLs the run crawled', () => {
  assert.ok(recheckRoute.length > 0, 'route not found in server.js');
  assert.match(recheckRoute, /\(results\.pages \|\| \[\]\)\.find\(\(p\) => samePage\(p\.url, url\)\)/);
  assert.match(recheckRoute, /if \(!stored\) \{[\s\S]{0,120}404/);
  // The URL that is actually visited is the stored one, not the one posted.
  assert.match(recheckRoute, /auditOnePage\(stored\.url,/);
});

test('the recheck route will not start a second browser during a run', () => {
  assert.match(recheckRoute, /runner\.runExclusive\(/);
  assert.match(recheckRoute, /BROWSER_BUSY/);
  assert.match(recheckRoute, /409/);
});

test('the recheck route writes nothing', () => {
  // Every db call in the route is a read. `saveRunIssues`, `finishRun` and the
  // rest would each rewrite a version somebody has already been sent.
  const writes = [...recheckRoute.matchAll(/db\.(\w+)\(/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(writes)].sort(), ['getRun', 'getRunIssues', 'getRunResults']);
});

test('the audit switches come from the stored page, not from the site today', () => {
  // `Array.isArray`, not a truthiness test: `[]` is "audited, found nothing"
  // and `null` is "never audited", and the two must not collapse.
  assert.match(recheckRoute, /const auditSeo = Array\.isArray\(stored\.seo\)/);
  assert.match(recheckRoute, /const auditA11y = Array\.isArray\(stored\.a11y\)/);
});
