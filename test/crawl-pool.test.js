// The crawl loads several pages at once — see crawlPool in lib/tester.js.
//
// What has to hold is that running in parallel changes how long a crawl takes
// and nothing else about it. The cases below are the ways a pool goes wrong
// while still looking like it works: a tab that finds the queue empty and gives
// up while another tab's page is about to fill it (the crawl stops early and
// reports a smaller site), more pages in flight than asked for, and a shared
// cap — screenshots, the accessibility budget — that two tabs both see as
// "one left" and both take.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  crawlPool,
  createBudget,
  clampCrawlTabs,
  crowdedTimingSuspect,
  crowdedFailureSuspect,
  CRAWL_TABS_DEFAULT,
  CRAWL_TABS_MAX,
} from '../lib/tester.js';
import { SLOW_PAGE_MS, SLOW_TTFB_MS } from '../lib/thresholds.js';

const tick = (ms) => new Promise((r) => setTimeout(r, ms));

// A tiny site: each page links to the pages listed for it, and loading takes
// `ms`. Returns what a crawl of it visited, in the order pages finished.
function fakeSite(links, { ms = 5, limit = Infinity } = {}) {
  const queue = ['/'];
  const seen = new Set(queue);
  const visited = [];
  let started = 0;
  const next = () => {
    if (!queue.length || started >= limit) return null;
    started++;
    return queue.shift();
  };
  const work = async (url) => {
    await tick(typeof ms === 'function' ? ms(url) : ms);
    visited.push(url);
    for (const l of links[url] || []) {
      if (!seen.has(l)) {
        seen.add(l);
        queue.push(l);
      }
    }
  };
  return { next, work, visited };
}

test('every page of the site is visited, however many tabs', async () => {
  const links = { '/': ['/a', '/b', '/c'], '/a': ['/a1', '/a2'], '/b': ['/b1'], '/a1': ['/deep'] };
  for (const tabs of [1, 2, 4, 8]) {
    const site = fakeSite(links);
    await crawlPool(tabs, site.next, site.work);
    assert.deepEqual(
      [...site.visited].sort(),
      ['/', '/a', '/a1', '/a2', '/b', '/b1', '/c', '/deep'],
      `${tabs} tab(s)`
    );
  }
});

test('an idle tab waits for a loading page to add links instead of giving up', async () => {
  // The entry page is the only URL until it finishes, so the other three tabs
  // find nothing at first. If they quit then, only the first tab is left and
  // the crawl runs one page at a time — or, worse, ends after the entry page.
  let inFlight = 0;
  let peak = 0;
  const links = { '/': ['/1', '/2', '/3', '/4', '/5', '/6', '/7', '/8'] };
  const site = fakeSite(links, { ms: 20 });
  await crawlPool(4, site.next, async (url, n) => {
    inFlight++;
    peak = Math.max(peak, inFlight);
    await site.work(url, n);
    inFlight--;
  });
  assert.equal(site.visited.length, 9);
  assert.equal(peak, 4, 'all four tabs went to work once the entry page had been read');
});

test('never more pages in flight than tabs', async () => {
  const links = { '/': Array.from({ length: 30 }, (_, i) => `/${i}`) };
  let inFlight = 0;
  let peak = 0;
  const site = fakeSite(links, { ms: () => 1 + Math.random() * 10 });
  await crawlPool(3, site.next, async (url, n) => {
    inFlight++;
    peak = Math.max(peak, inFlight);
    await site.work(url, n);
    inFlight--;
  });
  assert.equal(peak, 3);
  assert.equal(site.visited.length, 31);
});

test('the entry page is the first page recorded', async () => {
  // lib/crawlgraph.js falls back to pages[0] as the root of the depth walk.
  const site = fakeSite({ '/': ['/a', '/b'] });
  await crawlPool(4, site.next, site.work);
  assert.equal(site.visited[0], '/');
});

test('one tab crawls in queue order, exactly as the old loop did', async () => {
  const links = { '/': ['/a', '/b'], '/a': ['/c'], '/b': ['/d'] };
  const site = fakeSite(links, { ms: (u) => (u === '/a' ? 30 : 1) });
  await crawlPool(1, site.next, site.work);
  assert.deepEqual(site.visited, ['/', '/a', '/b', '/c', '/d']);
});

test('the page limit holds with several tabs', async () => {
  const links = { '/': Array.from({ length: 50 }, (_, i) => `/${i}`) };
  const site = fakeSite(links, { limit: 10 });
  await crawlPool(4, site.next, site.work);
  assert.equal(site.visited.length, 10);
});

test('an error stops new pages but lets the ones loading finish', async () => {
  const links = { '/': Array.from({ length: 20 }, (_, i) => `/${i}`) };
  const site = fakeSite(links, { ms: 10 });
  let finishedAfterError = 0;
  let errored = false;
  await assert.rejects(
    crawlPool(4, site.next, async (url, n) => {
      if (url === '/2') {
        errored = true;
        throw new Error('tab crashed');
      }
      await site.work(url, n);
      if (errored) finishedAfterError++;
    }),
    /tab crashed/
  );
  // The other tabs' pages completed rather than being abandoned mid-load…
  assert.ok(finishedAfterError > 0);
  // …and nothing new was started once the failure was seen.
  assert.ok(site.visited.length < 21);
});

test('a shared budget is never overdrawn by tabs taking at once', async () => {
  const budget = createBudget(3);
  const got = await Promise.all(
    Array.from({ length: 10 }, async () => {
      await tick(Math.random() * 5);
      return budget.take();
    })
  );
  assert.equal(got.filter(Boolean).length, 3);
  assert.equal(budget.left, 0);
});

test('a slot handed back can be taken again', () => {
  const budget = createBudget(1);
  assert.equal(budget.take(), true);
  assert.equal(budget.take(), false);
  budget.give();
  assert.equal(budget.take(), true);
});

test('an empty budget refuses from the start', () => {
  // How a run without accessibility checks gets no audited pages at all.
  assert.equal(createBudget(0).take(), false);
});

test('tab count is clamped, and nonsense falls back to the default', () => {
  assert.equal(clampCrawlTabs(1), 1);
  assert.equal(clampCrawlTabs(4), 4);
  assert.equal(clampCrawlTabs(CRAWL_TABS_MAX + 20), CRAWL_TABS_MAX);
  for (const bad of [0, -2, 2.5, 'abc', null, undefined, NaN]) {
    assert.equal(clampCrawlTabs(bad), CRAWL_TABS_DEFAULT, String(bad));
  }
  assert.equal(clampCrawlTabs('3'), 3);
});

// Pages measured while other tabs were loading are re-loaded alone before a
// timing finding is believed. Which ones is the whole question: miss one and a
// crowded number reaches the report; include too many and the speed-up goes.
const page = (over = {}) => ({
  ok: true,
  error: null,
  loadMs: 1500,
  perf: { timing: { ttfb: 300 } },
  vitals: { lcp: 1800, lcpRating: 'good' },
  ...over,
});

test('a page under every line is not re-checked', () => {
  assert.equal(crowdedTimingSuspect(page()), false);
  // At the line is not over it — the same `>` every check in the codebase uses.
  assert.equal(crowdedTimingSuspect(page({ loadMs: SLOW_PAGE_MS })), false);
});

test('each reading that raises a finding sends the page back alone', () => {
  assert.equal(crowdedTimingSuspect(page({ loadMs: SLOW_PAGE_MS + 1 })), true, 'slow load');
  assert.equal(crowdedTimingSuspect(page({ vitals: { lcp: 5000, lcpRating: 'poor' } })), true, 'poor LCP');
  assert.equal(crowdedTimingSuspect(page({ perf: { timing: { ttfb: SLOW_TTFB_MS + 1 } } })), true, 'slow server');
});

test('a page that failed is not re-checked for timing', () => {
  // Its failure already had visitPage's retry; there is no timing to correct.
  assert.equal(crowdedTimingSuspect(page({ ok: false, loadMs: 9000 })), false);
  assert.equal(crowdedTimingSuspect(page({ error: 'Timeout', loadMs: 35000 })), false);
});

test('a page with no perf or vitals data is judged on load time alone', () => {
  assert.equal(crowdedTimingSuspect(page({ perf: null, vitals: null })), false);
  assert.equal(crowdedTimingSuspect(page({ perf: null, vitals: null, loadMs: 6000 })), true);
});

test('a failure company could cause is sent back alone; a real answer is not', () => {
  // Timeouts, resets and a busy server can all be the other tabs' doing.
  assert.equal(crowdedFailureSuspect(page({ ok: false, error: 'Timeout 35000ms exceeded' })), true);
  for (const status of [503, 500, 429, 408]) {
    assert.equal(crowdedFailureSuspect(page({ ok: false, status })), true, String(status));
  }
  // A 404 or a 403 is the site's answer however many tabs asked.
  for (const status of [404, 410, 403, 401]) {
    assert.equal(crowdedFailureSuspect(page({ ok: false, status })), false, String(status));
  }
  assert.equal(crowdedFailureSuspect(page()), false, 'a page that loaded');
});
