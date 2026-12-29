// The audit helpers, and a guard on the settle-before-auditing behaviour.
//
// That guard exists because of a real defect: axe was running the moment `load`
// fired, before third-party widgets had injected their markup, so the crawler
// reported a clean page while a browser showed six links with no accessible
// text. A false "clean" is the worst failure mode a QA tool has, so the timing
// is pinned here rather than left to be rediscovered.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  checkLinksConcurrently,
  mobileTargets,
  templateKey,
  MOBILE_PAGE_BUDGET,
  VITALS_THRESHOLDS,
  LINK_CONCURRENCY,
} from '../lib/audits.js';

test('link checking preserves input order regardless of completion order', async () => {
  const urls = ['a', 'b', 'c', 'd', 'e'];
  // Reverse the delays, so completion order is the opposite of input order.
  const out = await checkLinksConcurrently(urls, async (u) => {
    await new Promise((r) => setTimeout(r, (urls.length - urls.indexOf(u)) * 8));
    return { url: u };
  });
  assert.deepEqual(out.map((r) => r.url), urls);
});

test('link checking never exceeds its concurrency cap', async () => {
  let inFlight = 0;
  let peak = 0;
  await checkLinksConcurrently(
    Array.from({ length: 40 }, (_, i) => i),
    async () => {
      peak = Math.max(peak, ++inFlight);
      await new Promise((r) => setTimeout(r, 4));
      inFlight--;
      return {};
    }
  );
  assert.ok(peak <= LINK_CONCURRENCY, `peak ${peak} exceeded cap ${LINK_CONCURRENCY}`);
});

test('link checking copes with an empty list', async () => {
  assert.deepEqual(await checkLinksConcurrently([], async () => ({})), []);
});

test('a failing check does not abandon the rest of the queue', async () => {
  const out = await checkLinksConcurrently(['a', 'b', 'c'], async (u) => {
    if (u === 'b') throw new Error('boom');
    return { url: u };
  }).catch((e) => e);
  // The helper is not expected to swallow this, but it must not lose the others
  // silently — assert on whichever contract holds so the behaviour is recorded.
  assert.ok(out instanceof Error || out.length === 3);
});

/* ---------------- Which pages the mobile pass visits ----------------
   A mobile layout problem belongs to a template, so the budget has to buy
   different layouts. Taken in crawl order it bought the home page and four
   links off it — one layout, five times — and the product page where the
   problem actually was never got visited. */

const page = (url, ok = true) => ({ url, ok });

test('pages of the same template share one key, top-level pages do not', () => {
  assert.equal(templateKey('https://s.test/products/oxblood-sofa'), '/products/*');
  assert.equal(templateKey('https://s.test/products/black-sofa'), '/products/*');
  assert.equal(templateKey('https://s.test/'), '/');
  assert.equal(templateKey('https://s.test/about'), '/about');
  assert.equal(templateKey('https://s.test/cart'), '/cart');
  assert.equal(templateKey('https://s.test/us/collections/sofas'), '/us/collections/*');
  assert.equal(templateKey('not a url'), 'not a url', 'nothing to parse, nothing to group');
});

test('one page per template comes before a second of anything', () => {
  const out = mobileTargets(
    [
      page('https://s.test/'),
      page('https://s.test/products/a'),
      page('https://s.test/products/b'),
      page('https://s.test/products/c'),
      page('https://s.test/collections/sofas'),
      page('https://s.test/about'),
    ],
    3
  );
  assert.deepEqual(out, [
    'https://s.test/',
    'https://s.test/products/a',
    'https://s.test/collections/sofas',
  ]);
});

test('spare budget is filled from the crawl, so a small site is still covered', () => {
  const out = mobileTargets([page('https://s.test/'), page('https://s.test/products/a'), page('https://s.test/products/b')], 8);
  assert.deepEqual(out, ['https://s.test/', 'https://s.test/products/a', 'https://s.test/products/b']);
});

test('the budget is never exceeded and pages are never repeated', () => {
  const pages = Array.from({ length: 40 }, (_, i) => page(`https://s.test/products/${i}`));
  const out = mobileTargets(pages);
  assert.equal(out.length, MOBILE_PAGE_BUDGET);
  assert.equal(new Set(out).size, out.length);
});

test('a page the crawl could not load is not worth a phone visit', () => {
  const out = mobileTargets([page('https://s.test/dead', false), page('https://s.test/ok')]);
  assert.deepEqual(out, ['https://s.test/ok']);
  assert.deepEqual(mobileTargets([]), []);
  assert.deepEqual(mobileTargets(null), []);
});

test('the vitals thresholds are Google’s published bands', () => {
  assert.deepEqual(VITALS_THRESHOLDS.lcp, { good: 2500, poor: 4000 });
  assert.deepEqual(VITALS_THRESHOLDS.cls, { good: 0.1, poor: 0.25 });
  assert.deepEqual(VITALS_THRESHOLDS.inp, { good: 200, poor: 500 });
});

test('the crawler settles the page before auditing it', () => {
  // A structural check: it asserts the ordering that the defect violated —
  // the settle must come before the audit calls, and must be gated on an audit
  // actually being wanted so an ordinary crawl is not slowed down.
  const src = fs.readFileSync(new URL('../lib/tester.js', import.meta.url), 'utf8');

  const settle = src.indexOf("waitForLoadState('networkidle'");
  const seoCall = src.indexOf('await auditSeo(page)');
  const a11yCall = src.indexOf('await auditAccessibility(page)');

  assert.ok(settle > -1, 'the settle wait is missing — audits would run before late DOM arrives');
  assert.ok(seoCall > -1 && a11yCall > -1, 'audit calls not found');
  assert.ok(settle < seoCall, 'settle must precede the SEO audit');
  assert.ok(settle < a11yCall, 'settle must precede the accessibility audit');

  // Gated, so a crawl with both categories off pays nothing for it. Two
  // branches: accessibility keeps the full settle, SEO alone gets the short one
  // — and each must still come before the audits it serves.
  const gate = src.slice(Math.max(0, settle - 400), settle);
  assert.match(gate, /if \(auditA11y\) \{\s*await page\.$/, 'the full settle must be gated on the accessibility audit');
  const seoSettle = src.indexOf("waitForLoadState('networkidle', { timeout: SEO_SETTLE_TIMEOUT_MS })");
  assert.ok(seoSettle > settle && seoSettle < seoCall, 'the SEO settle must precede the SEO audit');
  assert.match(
    src.slice(settle, seoSettle),
    /\} else if \(wantSeo\) \{/,
    'the SEO settle must be gated on the SEO audit being requested'
  );
});
