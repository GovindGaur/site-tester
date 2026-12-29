// pageFactsIndex: a grouped tab's per-page status and issue count, for every
// page of a run at once.
//
// It replaced a per-issue scan that cost a minute of CPU on a real site audit —
// 3,191 issues, each walking 1,000 pages and 4,131 issues — during which the API,
// being one thread, answered nothing else. So the tests pin two things: the
// answers are exactly the old ones, and the work no longer grows with issues
// times pages.
import test from 'node:test';
import assert from 'node:assert/strict';

import { pageFactsIndex, samePage } from '../lib/crawlgraph.js';

// The implementation this replaced, kept here as the reference it must agree
// with.
const reference = (url, results, allIssues) => {
  const page = results ? (results.pages || []).find((p) => samePage(p.url, url)) : null;
  return {
    httpStatus: page ? (page.status ?? null) : null,
    issueCount: allIssues.filter((i) => i.url && samePage(i.url, url)).length,
  };
};

const results = {
  pages: [
    { url: 'https://x.test/', status: 200 },
    { url: 'https://x.test/a/', status: 200 },
    // The same page again under a second spelling — the first one stored wins.
    { url: 'https://x.test/a#top', status: 500 },
    { url: 'https://x.test/gone', status: 404 },
    { url: 'https://x.test/nostatus' },
  ],
};
const issues = [
  { url: 'https://x.test/a' },
  { url: 'https://x.test/a/' },
  { url: 'https://x.test/a#section' },
  { url: 'https://x.test/gone' },
  { url: '' },
  { url: null },
  {},
];

test('the index gives the same answer as the per-issue scan for every URL', () => {
  const facts = pageFactsIndex(results, issues);
  const urls = [
    'https://x.test/',
    'https://x.test/a',
    'https://x.test/a/',
    'https://x.test/a#x',
    'https://x.test/gone',
    'https://x.test/nostatus',
    'https://x.test/never-crawled',
    '',
    undefined,
    'not a url',
  ];
  for (const url of urls) assert.deepEqual(facts(url), reference(url, results, issues), String(url));
});

test('a trailing slash and a #fragment are the same page, and the first stored copy wins', () => {
  const facts = pageFactsIndex(results, issues);
  assert.deepEqual(facts('https://x.test/a'), { httpStatus: 200, issueCount: 3 });
});

test('a pruned payload leaves the status unknown but still counts the issues', () => {
  const facts = pageFactsIndex(null, issues);
  assert.deepEqual(facts('https://x.test/gone'), { httpStatus: null, issueCount: 1 });
});

test('the work is proportional to pages plus issues, not their product', () => {
  // 2,000 pages and 6,000 issues, all looked up. The old scan did about 16
  // million URL parses for this; the index does 8,000 to build and one per
  // lookup. Generous bound so a slow CI machine cannot flake it, and still two
  // orders of magnitude under what the old shape needed.
  const pages = Array.from({ length: 2000 }, (_, i) => ({ url: `https://big.test/p${i}`, status: 200 }));
  const many = Array.from({ length: 6000 }, (_, i) => ({ url: `https://big.test/p${i % 2000}` }));
  const start = performance.now();
  const facts = pageFactsIndex({ pages }, many);
  for (const issue of many) facts(issue.url);
  const ms = performance.now() - start;
  assert.ok(ms < 2000, `took ${ms.toFixed(0)}ms`);
  assert.deepEqual(facts('https://big.test/p7'), { httpStatus: 200, issueCount: 3 });
});
