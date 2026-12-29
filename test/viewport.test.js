// The mobile pass used to ask only whether a viewport meta tag existed, which
// passed `width=1024` (desktop layout on a phone) and `user-scalable=no` (no
// zooming, WCAG 1.4.4) alike. These pin what the tag's contents now have to say.
//
// Also pins the decision that tap-target sizes are measured but not raised: the
// 24px rule fails anything short in either direction, so a full-width banner
// link 20px tall was being reported as an issue on every page that had one.

import test from 'node:test';
import assert from 'node:assert/strict';
import { parseViewport, viewportProblems } from '../lib/audits.js';
import { atomicIssues, diffIssues } from '../lib/issues.js';
import { mobileHasIssue } from '../lib/tester.js';

const ids = (content) => viewportProblems(content).map((p) => p.id);

/* ---------------- parsing ---------------- */

test('directives are read regardless of spacing, case or separator', () => {
  assert.deepEqual(parseViewport('width=device-width, initial-scale=1'), {
    width: 'device-width',
    'initial-scale': '1',
  });
  assert.deepEqual(parseViewport('WIDTH = Device-Width ; Initial-Scale = 1'), {
    width: 'device-width',
    'initial-scale': '1',
  });
});

test('a directive with no value is ignored rather than breaking the parse', () => {
  assert.deepEqual(parseViewport('width=device-width, , garbage'), { width: 'device-width' });
});

/* ---------------- what counts as a problem ---------------- */

test('the tag every site should have is clean', () => {
  assert.deepEqual(viewportProblems('width=device-width, initial-scale=1'), []);
});

test('initial-scale alone is accepted — browsers already fit the device width for it', () => {
  assert.deepEqual(viewportProblems('initial-scale=1'), []);
});

test('a fixed pixel width is reported: the phone gets the desktop layout', () => {
  assert.deepEqual(ids('width=1024'), ['viewport-fixed-width']);
  assert.match(viewportProblems('width=1024')[0].detail, /width=1024/);
});

test('a tag that says neither width nor scale is not fitting anything', () => {
  assert.deepEqual(ids('user-scalable=1'), ['viewport-no-device-width']);
});

test('an empty or missing content attribute is its own finding', () => {
  assert.deepEqual(ids(''), ['viewport-empty']);
  assert.deepEqual(ids(null), ['viewport-empty']);
  assert.deepEqual(ids(undefined), ['viewport-empty']);
});

test('blocking pinch-zoom is reported, both ways of writing it', () => {
  assert.deepEqual(ids('width=device-width, user-scalable=no'), ['viewport-zoom-disabled']);
  assert.deepEqual(ids('width=device-width, user-scalable=0'), ['viewport-zoom-disabled']);
});

test('a maximum-scale under 2 blocks the 200% WCAG requires', () => {
  assert.deepEqual(ids('width=device-width, maximum-scale=1'), ['viewport-zoom-disabled']);
  assert.deepEqual(ids('width=device-width, maximum-scale=1.5'), ['viewport-zoom-disabled']);
  assert.deepEqual(viewportProblems('width=device-width, maximum-scale=2'), []);
  assert.deepEqual(viewportProblems('width=device-width, maximum-scale=5'), []);
});

test('the real NextDivan tag: device-width is right, the zoom lock is not', () => {
  const problems = viewportProblems('initial-scale=1,user-scalable=no,maximum-scale=1,width=device-width');
  assert.deepEqual(problems.map((p) => p.id), ['viewport-zoom-disabled']);
  // Both offending directives are named, so nobody has to guess which to delete.
  assert.match(problems[0].detail, /user-scalable=no/);
  assert.match(problems[0].detail, /maximum-scale=1/);
});

test('a tag can be wrong in more than one way at once', () => {
  assert.deepEqual(ids('width=1024, user-scalable=no'), ['viewport-fixed-width', 'viewport-zoom-disabled']);
});

/* ---------------- how they become issues ---------------- */

const mobileRun = (m) => atomicIssues({ pages: [], mobile: [m] });

test('a zoom-locked viewport becomes one Mobile layout issue', () => {
  const issues = mobileRun({
    url: 'https://shop.test/',
    hasViewportMeta: true,
    viewportContent: 'width=device-width, user-scalable=no',
  });
  assert.equal(issues.length, 1);
  assert.equal(issues[0].type, 'Mobile layout');
  assert.equal(issues[0].key, 'mobile|viewport|viewport-zoom-disabled');
});

test('a missing tag reports that, and not also that its contents are empty', () => {
  const issues = mobileRun({ url: 'https://shop.test/', hasViewportMeta: false, viewportContent: '' });
  assert.equal(issues.length, 1);
  assert.match(issues[0].detail, /No viewport meta tag/);
});

/* ---------------- one tag, one issue ---------------- */

const page = (url, viewportContent) => ({ url, hasViewportMeta: true, viewportContent });
const runPages = (mobile) => atomicIssues({ pages: [], mobile });

test('the same bad tag on six pages is one issue, not six', () => {
  const bad = 'initial-scale=1,user-scalable=no,maximum-scale=1,width=device-width';
  const issues = runPages([
    page('https://shop.test/', bad),
    page('https://shop.test/beds', bad),
    page('https://shop.test/about', bad),
    page('https://shop.test/contact', bad),
    page('https://shop.test/delivery', bad),
    page('https://shop.test/faq', bad),
  ]);
  assert.equal(issues.length, 1);
  assert.match(issues[0].detail, /on all 6 pages checked/);
  // Anchored to a real page, so the evidence panel can still find its screenshot.
  assert.equal(issues[0].url, 'https://shop.test/');
});

test('a page whose tag genuinely differs is not swallowed by the majority', () => {
  const issues = runPages([
    page('https://shop.test/', 'width=device-width, user-scalable=no'),
    page('https://shop.test/beds', 'width=device-width, user-scalable=no'),
    page('https://shop.test/legacy', 'width=1024'),
  ]);
  assert.equal(issues.length, 2);
  assert.deepEqual(
    issues.map((i) => i.url).sort(),
    ['https://shop.test/', 'https://shop.test/legacy']
  );
});

test('crawling one more page does not retire the issue and raise it again', () => {
  const bad = 'width=device-width, user-scalable=no';
  const before = runPages([page('https://shop.test/', bad), page('https://shop.test/beds', bad)]);
  const after = runPages([
    page('https://shop.test/', bad),
    page('https://shop.test/beds', bad),
    page('https://shop.test/about', bad),
  ]);
  assert.equal(before[0].key, after[0].key, 'the page count must stay out of the key');
  assert.notEqual(before[0].detail, after[0].detail, 'but the count is still reported');
});

test('fixing one directive and leaving the other reads as one fixed, one still open', () => {
  const before = runPages([page('https://shop.test/', 'width=1024, user-scalable=no')]);
  const after = runPages([page('https://shop.test/', 'width=device-width, user-scalable=no')]);
  assert.equal(before.length, 2);
  assert.equal(after.length, 1);

  const { added, fixed, ongoing } = diffIssues(before, after);
  assert.equal(added.length, 0, 'nothing new appeared — the tag was only edited');
  assert.equal(fixed.length, 1);
  assert.match(fixed[0].detail, /width=1024/);
  assert.equal(ongoing.length, 1);
  assert.match(ongoing[0].detail, /Pinch-zoom is disabled/);
});

test('rewriting the tag without fixing the problem still reads as still-open', () => {
  // The churn this guards against: the tag gains a directive, every viewport
  // issue on the site retires and comes back as new, and the version diff says
  // a fix landed when nothing did.
  const before = runPages([page('https://shop.test/', 'width=device-width, user-scalable=no')]);
  const after = runPages([page('https://shop.test/', 'width=device-width, user-scalable=no, shrink-to-fit=no')]);
  const { added, fixed, ongoing } = diffIssues(before, after);
  assert.deepEqual([added.length, fixed.length, ongoing.length], [0, 0, 1]);
});

test('when the problem is shared but the tags differ, the issue says so', () => {
  const issues = runPages([page('https://shop.test/', 'width=1024'), page('https://shop.test/beds', 'width=800')]);
  assert.equal(issues.length, 1);
  assert.match(issues[0].detail, /the tag itself differs between them/);
});

/* ---------------- which pages are worth photographing ---------------- */

test('a zoom lock alone does not cost a screenshot on every crawled page', () => {
  // The page renders normally, so the shot shows nothing — and the tag is
  // site-wide, so this would be one useless JPEG per page in the payload.
  assert.equal(
    mobileHasIssue({ overflowPx: 0, hasViewportMeta: true, viewportContent: 'width=device-width, user-scalable=no' }),
    false
  );
});

test('the viewport faults that do render wrong are still photographed', () => {
  assert.equal(mobileHasIssue({ overflowPx: 0, hasViewportMeta: false, viewportContent: '' }), true);
  assert.equal(mobileHasIssue({ overflowPx: 0, hasViewportMeta: true, viewportContent: 'width=1024' }), true);
  assert.equal(mobileHasIssue({ overflowPx: 40, hasViewportMeta: true, viewportContent: 'width=device-width' }), true);
});

test('small tap targets alone no longer trigger a screenshot either', () => {
  assert.equal(
    mobileHasIssue({
      overflowPx: 0,
      hasViewportMeta: true,
      viewportContent: 'width=device-width, initial-scale=1',
      tapTargetsTooSmall: [{ label: 'My account', w: 85, h: 19 }],
    }),
    false
  );
});

test('sideways scroll stays per page — templates differ', () => {
  const issues = runPages([
    { url: 'https://shop.test/', hasViewportMeta: true, viewportContent: 'width=device-width', overflowPx: 40, viewportWidth: 390 },
    { url: 'https://shop.test/beds', hasViewportMeta: true, viewportContent: 'width=device-width', overflowPx: 120, viewportWidth: 390 },
  ]);
  assert.equal(issues.length, 2);
  assert.deepEqual(issues.map((i) => i.key).sort(), [
    'mobile|https://shop.test/beds|overflow',
    'mobile|https://shop.test/|overflow',
  ]);
});

test('small tap targets are measured but never raised as issues', () => {
  const issues = mobileRun({
    url: 'https://shop.test/',
    hasViewportMeta: true,
    viewportContent: 'width=device-width, initial-scale=1',
    tapTargetsTooSmall: [
      { label: 'Free Samples', w: 360, h: 20 },
      { label: 'My account', w: 85, h: 19 },
    ],
  });
  assert.deepEqual(issues, [], 'a clean page with short links must produce nothing');
});

// The SEO pass used to raise `missing-viewport` too, and was skipped on pages
// the mobile pass had already covered. That check has been retired — a viewport
// is a mobile-rendering concern, not a search one — so the only thing left is
// the mobile pass, and crawls stored before the retirement must not resurrect it.

test('a missing viewport is reported once, by the mobile pass', () => {
  const results = {
    pages: [{ url: 'https://shop.test/', ok: true, seo: [] }],
    mobile: [{ url: 'https://shop.test/', hasViewportMeta: false, viewportContent: '' }],
  };
  const issues = atomicIssues(results);
  assert.equal(issues.filter((i) => /viewport/i.test(i.detail)).length, 1);
  assert.equal(issues[0].type, 'Mobile layout');
});

test('a retired SEO viewport finding on an older crawl is not resurrected', () => {
  // `p.seo` is stored with the run, so every crawl taken before the check was
  // retired still carries it. Without the retirement list it would be raised
  // against a catalogue that no longer knows the id, and shown as
  // "Failed the missing-viewport check" under an "Other" area.
  const issues = atomicIssues({
    pages: [{ url: 'https://shop.test/', ok: true, seo: [{ id: 'missing-viewport', detail: 'No viewport meta tag' }] }],
  });
  assert.deepEqual(issues.filter((i) => i.type === 'SEO'), []);
});

test('retired Open Graph findings on an older crawl are not resurrected either', () => {
  const issues = atomicIssues({
    pages: [
      {
        url: 'https://shop.test/',
        ok: true,
        seo: [
          { id: 'missing-og-title', detail: 'No Open Graph title' },
          { id: 'missing-og-image', detail: 'No Open Graph image' },
          { id: 'missing-twitter-card', detail: 'No twitter:card tag' },
        ],
      },
    ],
  });
  assert.deepEqual(issues.filter((i) => i.type === 'SEO'), []);
});

test('other SEO findings on a mobile-checked page are untouched', () => {
  const issues = atomicIssues({
    pages: [{ url: 'https://shop.test/', ok: true, seo: [{ id: 'missing-h1', detail: 'No H1' }] }],
    mobile: [{ url: 'https://shop.test/', hasViewportMeta: true, viewportContent: 'width=device-width' }],
  });
  assert.equal(issues.length, 1);
  assert.equal(issues[0].type, 'SEO');
});
