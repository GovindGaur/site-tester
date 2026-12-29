// Evidence for page-level issues — a broken image, a slow page, an axe
// violation. These have no test behind them, so their accordion is rebuilt from
// what the crawl already stored. The join is issue.url -> page record, and the
// issue key says which finding on that page the row refers to.
//
// Worth testing carefully: this is what turns 363 one-line rows into something
// actionable, and a wrong join would attach the wrong page's evidence to a
// finding — worse than showing none at all.
import test from 'node:test';
import assert from 'node:assert/strict';
import { issueEvidence, buildLinkSources, perfNotes } from '../lib/evidence.js';
import { issueTarget } from '../lib/issueshot.js';

const PAGE = {
  url: 'https://shop.test/thing',
  status: 200,
  ok: true,
  loadMs: 4200,
  brokenImages: ['https://shop.test/a.jpg', 'https://shop.test/b.jpg'],
  jsErrors: ['TypeError: x is not a function', 'Another error'],
  perf: {
    timing: { ttfb: 3200, domContentLoaded: 3800, load: 4190, transferKB: 24 },
    requestCount: 49,
    totalKB: 557,
    slowest: [{ url: 'https://shop.test/big.js', ms: 909, kb: 61, type: 'script' }],
    largest: [{ url: 'https://shop.test/hero.jpg', ms: 500, kb: 800, type: 'img' }],
  },
  a11y: [
    {
      id: 'link-name',
      impact: 'serious',
      help: 'Links must have discernible text',
      helpUrl: 'https://deque.test/link-name',
      target: '#tp-link',
      summary: 'Fix all of the following: '.repeat(30),
    },
  ],
  seo: [
    { id: 'missing-og-title', detail: 'No Open Graph title' },
    { id: 'missing-canonical', detail: 'No canonical link' },
  ],
  seoMeta: { title: 'Thing', description: 'A thing', h1Count: 2 },
  vitals: { lcp: 5000, cls: 0, inp: null, lcpRating: 'poor', clsRating: 'good', inpRating: null },
  screenshot: 'data:image/jpeg;base64,AAAA',
  internalLinks: [],
};
const RESULTS = { pages: [PAGE], externalLinks: [], mobile: [], functionality: [] };

// The same page as the mobile pass saw it: its own measurements, its own
// screenshot, and a path back to each tap target it measured.
const MOBILE_PAGE = {
  url: PAGE.url,
  ok: true,
  viewportWidth: 390,
  overflowPx: 40,
  widest: { selector: '.hero', width: 430 },
  hasViewportMeta: false,
  tapTargetsTooSmall: [
    { label: 'Visit our Showroom', w: 29, h: 18, selector: 'body > nav > a:nth-of-type(2)' },
    { label: 'Sale | Up to 50% off', w: 55, h: 15, selector: '#sale-banner a' },
    // Measured, but the audit could not name a path back to it.
    { label: 'Gone since the run', w: 20, h: 20 },
  ],
  screenshot: 'data:image/jpeg;base64,BBBB',
};
const MOBILE_RESULTS = { pages: [PAGE], externalLinks: [], mobile: [MOBILE_PAGE], functionality: [] };

const issue = (key, type, detail, url = PAGE.url) => ({ key, type, url, detail });

test('a broken image names the image, and the others on the same page', () => {
  const built = issueEvidence(
    issue('img|https://shop.test/thing|https://shop.test/a.jpg', 'Broken image', 'https://shop.test/a.jpg'),
    RESULTS
  );
  const urls = built.evidence.findings.map((f) => f.url);
  assert.equal(urls[0], 'https://shop.test/a.jpg', 'the issue image comes first');
  assert.ok(urls.includes('https://shop.test/b.jpg'), 'the other broken image is context');
  assert.equal(built.slot, 0, 'the page screenshot is reachable');
  assert.equal(built.evidence.hasShot, true);
});

test('a slow page explains itself with timings and its slowest resources', () => {
  const { evidence } = issueEvidence(
    issue('slow|https://shop.test/thing', 'Slow load', 'Load time 4200ms'),
    RESULTS
  );
  const ttfb = evidence.steps.find((s) => s.action.includes('TTFB'));
  assert.equal(ttfb.result, '3200ms');
  assert.equal(ttfb.ok, false, 'a 3.2s TTFB is not ok');
  assert.match(evidence.fix, /TTFB 3200ms/, 'the diagnosis names the actual cause');
  assert.equal(evidence.findings[0].url, 'https://shop.test/big.js');
  assert.equal(evidence.findingsLabel, 'Slowest resources on this page');
});

test('the slow-page diagnosis is the same one the spreadsheet prints', () => {
  // perfNotes is shared with lib/report.js precisely so these cannot diverge.
  assert.match(perfNotes(PAGE), /TTFB 3200ms/);
  assert.equal(perfNotes({}), '', 'a page with no perf data gets no diagnosis');
});

test('an accessibility issue is matched to its exact violation and links the docs', () => {
  const { evidence } = issueEvidence(
    issue('a11y|https://shop.test/thing|link-name|#tp-link', 'Accessibility', '[serious] Links must have discernible text — #tp-link'),
    RESULTS
  );
  assert.equal(evidence.findings[0].status, 'serious');
  assert.equal(evidence.findings[0].where, '#tp-link');
  assert.ok(evidence.findings[0].detail.length <= 200, 'the axe summary is trimmed');
  assert.equal(evidence.findings[1].url, 'https://deque.test/link-name');
});

test('an axe target containing a pipe still matches its violation', () => {
  // The issue key is pipe-delimited and a CSS selector may contain one, so the
  // tail has to be rejoined rather than read as a single segment.
  const target = 'a[href="?a=1|2"]';
  const results = {
    pages: [{ ...PAGE, a11y: [{ id: 'x', impact: 'critical', help: 'H', helpUrl: 'u', target, summary: '' }] }],
  };
  const { evidence } = issueEvidence(
    issue(`a11y|https://shop.test/thing|x|${target}`, 'Accessibility', ''),
    results
  );
  assert.equal(evidence.findings[0].where, target);
});

test('an SEO finding carries the page meta as context, and its own text as the fix', () => {
  const { evidence } = issueEvidence(
    issue('seo|https://shop.test/thing|missing-og-title', 'SEO', 'No Open Graph title'),
    RESULTS
  );
  assert.equal(evidence.fix, 'No Open Graph title');
  assert.equal(evidence.steps.find((s) => s.action === 'H1 count').ok, false, 'two H1s is not ok');
  assert.deepEqual(
    evidence.findings.map((f) => f.label),
    ['missing-canonical'],
    'the other finding on the page, not itself'
  );
});

test('a poor LCP points at the heaviest resources', () => {
  const { evidence } = issueEvidence(
    issue('vitals|https://shop.test/thing|lcp', 'Web Vitals', 'Largest Contentful Paint 5000ms'),
    RESULTS
  );
  assert.match(evidence.fix, /hero image/);
  assert.equal(evidence.findings[0].url, 'https://shop.test/hero.jpg');
  assert.equal(evidence.findings[0].status, '500ms');
});

test('a JS error keeps the full message as markup, not a clipped line', () => {
  const { evidence } = issueEvidence(
    issue('js|https://shop.test/thing|TypeError', 'JavaScript error', 'TypeError: x is not a function'),
    RESULTS
  );
  assert.equal(evidence.html[0].code, 'TypeError: x is not a function');
  assert.deepEqual(evidence.findings.map((f) => f.detail), ['Another error']);
});

test('a dead page names every crawled page that links to it', () => {
  const results = {
    pages: [
      { url: 'https://shop.test/dead', status: 404, ok: false, loadMs: 90, brokenImages: [], jsErrors: [], internalLinks: [] },
      { url: 'https://shop.test/a', ok: true, internalLinks: ['https://shop.test/dead'] },
      { url: 'https://shop.test/b', ok: true, internalLinks: ['https://shop.test/dead'] },
    ],
  };
  const { evidence } = issueEvidence(
    issue('load|https://shop.test/dead', 'Page failed to load', 'HTTP status 404', 'https://shop.test/dead'),
    results,
    buildLinkSources(results.pages)
  );
  assert.deepEqual(evidence.findings.map((f) => f.url), ['https://shop.test/a', 'https://shop.test/b']);
  assert.match(evidence.fix, /2 crawled page\(s\) link to it/);
  assert.equal(evidence.findingsLabel, 'Pages that link to this dead URL');
});

test('a 5xx is described as a server fault, not a missing page', () => {
  const results = {
    pages: [{ url: 'https://shop.test/boom', status: 503, ok: false, loadMs: 20, retried: true, confirmedFailure: true, brokenImages: [], jsErrors: [], internalLinks: [] }],
  };
  const { evidence } = issueEvidence(
    issue('load|https://shop.test/boom', 'Page failed to load', 'HTTP status 503', 'https://shop.test/boom'),
    results
  );
  assert.match(evidence.fix, /server-side fault/);
  const retry = evidence.steps.find((s) => s.action.includes('Tried again'));
  assert.equal(retry.ok, false);
  assert.match(retry.result, /not a blip/);
});

test('buildLinkSources caps its list and does not repeat a page', () => {
  const pages = Array.from({ length: 15 }, (_, i) => ({
    url: `https://shop.test/p${i}`,
    internalLinks: ['https://shop.test/dead', 'https://shop.test/dead'],
  }));
  const from = buildLinkSources(pages).get('https://shop.test/dead');
  assert.equal(from.length, 10, 'capped at ten sources');
  assert.equal(new Set(from).size, 10, 'each source listed once');
});

test('steps never repeat the page URL — the accordion prints it once', () => {
  for (const [key, type, detail] of [
    ['slow|https://shop.test/thing', 'Slow load', 'Load time 4200ms'],
    ['img|https://shop.test/thing|https://shop.test/a.jpg', 'Broken image', 'https://shop.test/a.jpg'],
    ['seo|https://shop.test/thing|missing-og-title', 'SEO', 'No Open Graph title'],
  ]) {
    const { evidence } = issueEvidence(issue(key, type, detail), RESULTS);
    assert.equal(evidence.url, PAGE.url, 'the URL is carried once, at the top');
    for (const s of evidence.steps) {
      assert.ok(!s.action.includes(PAGE.url), `step "${s.action}" repeats the URL`);
    }
  }
});

test('an unknown issue type gets no accordion rather than an empty one', () => {
  // Functionality failures carry their test's own trace, so they are not built
  // here; anything genuinely new gets nothing rather than a misleading shell.
  assert.equal(issueEvidence(issue('func|Something', 'Functionality failure', '', ''), RESULTS), null);
  assert.equal(issueEvidence(issue('weird|x', 'Something New', ''), RESULTS), null);
});

test('an issue whose page is no longer in the payload still builds', () => {
  const built = issueEvidence(
    issue('js|https://shop.test/gone|boom', 'JavaScript error', 'boom', 'https://shop.test/gone'),
    RESULTS
  );
  assert.ok(built, 'it does not throw or return null');
  assert.equal(built.slot, -1, 'and offers no screenshot');
  assert.equal(built.evidence.hasShot, undefined);
});

test('a page with no screenshot reports no screenshot', () => {
  const results = { pages: [{ ...PAGE, screenshot: null }] };
  const built = issueEvidence(
    issue('img|https://shop.test/thing|https://shop.test/a.jpg', 'Broken image', 'https://shop.test/a.jpg'),
    results
  );
  assert.equal(built.slot, -1);
  assert.equal(built.evidence.hasShot, undefined);
});

/* ---------------- Which issues can be pinpointed ----------------
   issueTarget decides what the on-demand screenshot opens and what it rings.
   Getting this wrong either points at nothing or, worse, rings the wrong
   element and sends somebody to fix the wrong thing. */

test('an accessibility issue is pinpointed by the selector axe returned', () => {
  const t = issueTarget(
    issue('a11y|https://shop.test/thing|link-name|#tp-link', 'Accessibility', ''),
    RESULTS
  );
  assert.equal(t.url, PAGE.url);
  assert.equal(t.selector, '#tp-link');
});

test('a broken image is pinpointed by its resolved src', () => {
  const t = issueTarget(
    issue('img|https://shop.test/thing|https://shop.test/a.jpg', 'Broken image', 'https://shop.test/a.jpg'),
    RESULTS
  );
  assert.equal(t.imageSrc, 'https://shop.test/a.jpg');
  assert.equal(t.selector, undefined, 'matched in-page by src, not by selector');
});

test('issues with no single element open the page without a marker', () => {
  for (const [key, type] of [
    ['slow|https://shop.test/thing', 'Slow load'],
    ['js|https://shop.test/thing|x', 'JavaScript error'],
    ['seo|https://shop.test/thing|missing-og-title', 'SEO'],
    ['vitals|https://shop.test/thing|lcp', 'Web Vitals'],
  ]) {
    const t = issueTarget(issue(key, type, ''), RESULTS);
    assert.equal(t.url, PAGE.url, `${type} still opens its page`);
    assert.ok(!t.selector && !t.imageSrc, `${type} has nothing to ring`);
  }
});

test('a mobile issue rings the widest element when one was recorded', () => {
  const results = {
    pages: [PAGE],
    mobile: [{ url: PAGE.url, overflowPx: 40, widest: { selector: '.hero', width: 430 } }],
  };
  const t = issueTarget(issue('mobile|https://shop.test/thing|overflow', 'Mobile layout', ''), results);
  assert.equal(t.selector, '.hero');
});

test('a tap target is rung by the path the audit recorded for it', () => {
  const t = issueTarget(
    issue('mobile|https://shop.test/thing|tap|Visit our Showroom', 'Mobile layout', ''),
    MOBILE_RESULTS
  );
  assert.equal(t.selector, 'body > nav > a:nth-of-type(2)');
  assert.match(t.what, /Visit our Showroom/);
});

test('a tap target whose label contains a pipe still matches', () => {
  const t = issueTarget(
    issue('mobile|https://shop.test/thing|tap|Sale | Up to 50% off', 'Mobile layout', ''),
    MOBILE_RESULTS
  );
  assert.equal(t.selector, '#sale-banner a');
});

// Shot at 1366px the finding makes no sense: the element is a different size,
// and the page may not even lay it out there.
test('every mobile issue asks to be captured on a phone', () => {
  for (const key of [
    'mobile|https://shop.test/thing|overflow',
    'mobile|https://shop.test/thing|viewport',
    'mobile|https://shop.test/thing|tap|Visit our Showroom',
    'mobile|https://shop.test/thing|tap|Gone since the run',
  ]) {
    assert.equal(issueTarget(issue(key, 'Mobile layout', ''), MOBILE_RESULTS).mobile, true, key);
  }
});

test('a missing viewport tag does not borrow the widest element', () => {
  const t = issueTarget(issue('mobile|https://shop.test/thing|viewport', 'Mobile layout', ''), MOBILE_RESULTS);
  assert.ok(!t.selector, 'the tag is a property of the page, not of anything on it');
});

test('a tap target the audit recorded no path for opens the page unmarked', () => {
  const t = issueTarget(
    issue('mobile|https://shop.test/thing|tap|Gone since the run', 'Mobile layout', ''),
    MOBILE_RESULTS
  );
  assert.ok(!t.selector);
  assert.equal(t.url, PAGE.url);
});

/* ---------------- Which stored shot an issue gets ----------------
   A mobile finding is about the phone rendering. The desktop crawl's picture of
   the same URL is a different layout, in which a 29×18px tap target looks
   perfectly big — so showing it reads as the run having flagged nothing. */

test('a mobile issue takes the phone-width shot, not the desktop one', () => {
  const built = issueEvidence(
    issue('mobile|https://shop.test/thing|tap|Visit our Showroom', 'Mobile layout', ''),
    MOBILE_RESULTS
  );
  assert.equal(built.shotKind, 'mobile');
  assert.equal(built.slot, 0, 'indexed against the mobile list, not the crawled pages');
  assert.equal(built.evidence.hasShot, true);
});

test('the mobile slot indexes the mobile list, which the crawl does not line up with', () => {
  const results = {
    ...MOBILE_RESULTS,
    // The mobile pass visits a handful of pages, so the same page sits at a
    // different index in each list — this is the join the wrong slot would break.
    pages: [{ ...PAGE, url: 'https://shop.test/other' }, PAGE],
    mobile: [{ url: 'https://shop.test/other' }, MOBILE_RESULTS.mobile[0]],
  };
  const built = issueEvidence(
    issue('mobile|https://shop.test/thing|overflow', 'Mobile layout', ''),
    results
  );
  assert.equal(built.slot, 1);
  assert.equal(built.shotKind, 'mobile');
});

test('a mobile issue with no phone shot offers none rather than the desktop one', () => {
  const results = { ...MOBILE_RESULTS, mobile: [{ ...MOBILE_RESULTS.mobile[0], screenshot: null }] };
  const built = issueEvidence(
    issue('mobile|https://shop.test/thing|overflow', 'Mobile layout', ''),
    results
  );
  assert.equal(built.slot, -1, 'the page shot beside it is not a substitute');
  assert.equal(built.evidence.hasShot, undefined);
});

test('everything else still takes the page shot the crawl stored', () => {
  const built = issueEvidence(
    issue('img|https://shop.test/thing|https://shop.test/a.jpg', 'Broken image', 'https://shop.test/a.jpg'),
    MOBILE_RESULTS
  );
  assert.equal(built.shotKind, 'pages');
  assert.equal(built.slot, 0);
  assert.equal(built.evidence.hasShot, true);
});

test('an issue with no URL cannot be screenshotted at all', () => {
  assert.equal(issueTarget(issue('func|X', 'Functionality failure', '', ''), RESULTS), null);
  assert.equal(issueTarget(null, RESULTS), null);
});
