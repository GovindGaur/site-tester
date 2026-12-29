// Re-auditing one page, and the honest reading of what came back.
//
// Semrush's Crawled Pages has a Reaudit button per row, and it rewrites the
// campaign's data with what it finds. This one deliberately does not. A run
// here is a numbered version that a client's spreadsheet was generated from, so
// a recheck reports and never writes: the stored run, its issue list and the
// next run's new/fixed diff are exactly what they were.
//
// The hard part is not fetching the page again. It is that most of what the
// crawl knows about a page, it learned from the *other* pages.
//
//   - "This title is a duplicate" is a statement about two pages. One page
//     cannot be a duplicate of itself.
//   - "This page links to something broken" is read from the status of the page
//     at the other end, which nothing here fetched.
//   - "Nothing links to this page" is a fact about every other page's links.
//
// A recheck that quietly dropped those would report them as fixed, and the
// single worst thing this tool can do is tell somebody a problem is gone when
// nobody looked. So the classification below is built the other way round: an
// issue counts as fixed only where the *old* page record, judged on its own by
// the same rules, would have raised it. Anything the old record could not raise
// alone is reported as not re-checked — which is what actually happened to it.
//
// The pleasant consequence is that this needs no hand-maintained list of which
// checks are site-wide. Add a cross-page rule to lib/issues.js and it falls into
// "not re-checked" on its own, because it will not fire on one page in
// isolation. A list would have to be remembered; this cannot be forgotten.

import { atomicIssues } from './issues.js';
import { pageKey } from './crawlgraph.js';

/* Checks that are a stopwatch reading rather than a fact about the page.
 *
 * Found by running this against a real page. The crawl recorded it at 841ms; a
 * recheck of the same unchanged page measured 5050ms and duly reported "slow
 * load" and "poor LCP" as *new since this version*. Nothing about the site had
 * changed. A recheck is one cold browser launch with an empty cache and a
 * connection being opened for the first time, and a crawl is the fiftieth page
 * of a warm session — the two numbers are not measurements of the same thing.
 *
 * Reported as timings rather than as verdicts, in both directions: a page that
 * happens to load fast during a recheck has not proved its slow-load finding
 * fixed either. The summary still shows what it took, beside what the run
 * recorded, which is the honest form of this — a reading, not a judgement.
 */
const TIMING_PREFIXES = ['slow|', 'vitals|'];
const isTiming = (key) => TIMING_PREFIXES.some((p) => String(key).startsWith(p));

/** One page dressed as a whole run, so the real rule engine can judge it. The
 *  empty arrays matter as much as the page does: functionality, mobile and
 *  external-link findings belong to the run, and a recheck that invented an
 *  empty set for them would read as "all fixed". They are never compared —
 *  nothing they raise survives the `was` filter below. */
const asRun = (record, { mode = null, sitemapUrls = null } = {}) => ({
  // The page's own URL as the entry point. This is what keeps `orphan-page`
  // from firing on every recheck: the entry URL is reachable by definition, so
  // a page judged alone is never unlinked. Orphan status then lands in "not
  // re-checked", which is the truth — it is a fact about the other pages.
  startUrl: record.url,
  mode,
  pages: [record],
  functionality: [],
  externalLinks: [],
  mobile: [],
  tls: null,
  sitemapUrls,
});

/** What this one page record raises when judged alone.
 *
 *  Filtered to the page itself: the sitemap checks walk every declared URL, and
 *  although they only report on pages that were crawled, keeping the filter
 *  means a future rule that reports against a different URL cannot leak into
 *  this page's row. */
function inIsolation(record, context) {
  if (!record || !record.url) return new Map();
  const out = new Map();
  for (const issue of atomicIssues(asRun(record, context))) {
    if (issue.url && sameIsh(issue.url, record.url)) out.set(issue.key, issue);
  }
  return out;
}

// The crawl's page identity (no fragment, no trailing slash), ignoring case, so
// "did this rule fire for this page?" is asked the same way on both sides.
const sameIsh = (a, b) => norm(a) === norm(b);
const norm = (raw) => pageKey(raw).toLowerCase();

/**
 * Compare a fresh visit against what the run recorded for the same page.
 *
 * @param stored   the page record from the stored crawl, or null if pruned
 * @param fresh    the page record from the visit just made
 * @param issues   the run's stored issues *for this page only*
 * @param sitemapUrls the run's sitemap, so the sitemap-gated checks (noindex,
 *                 meta-nofollow, sitemap-bad-url) can be judged rather than
 *                 skipped — it was read at crawl time and is stored with the run
 * @param mode     the run's mode, so a broken-links run's recheck reports the
 *                 same narrow set of things the run itself did
 *
 * @returns {{fixed:Array, stillOpen:Array, notRechecked:Array, appeared:Array}}
 */
export function compareRecheck({ stored = null, fresh, issues = [], sitemapUrls = null, mode = null } = {}) {
  const context = { mode, sitemapUrls };
  const was = inIsolation(stored, context);
  const now = inIsolation(fresh, context);

  const fixed = [];
  const stillOpen = [];
  const notRechecked = [];
  for (const issue of issues) {
    // A stopwatch reading. Re-run, but not comparably — see TIMING_PREFIXES.
    if (isTiming(issue.key)) {
      notRechecked.push({ ...issue, reason: 'timing' });
      continue;
    }
    // Not raisable from this page alone — so nothing that just happened can
    // speak to it either way.
    if (!was.has(issue.key)) {
      notRechecked.push({ ...issue, reason: 'site-wide' });
      continue;
    }
    (now.has(issue.key) ? stillOpen : fixed).push(issue);
  }

  // New since the run. Three exclusions, each one a false claim avoided:
  //
  //   - already in the run's list, so not new;
  //   - raised by the old record in isolation too, so an artefact of judging
  //     one page alone rather than a change to the page;
  //   - a timing, which a single cold visit cannot assert has got worse.
  const storedKeys = new Set(issues.map((i) => i.key));
  const appeared = [...now.values()].filter(
    (i) => !storedKeys.has(i.key) && !was.has(i.key) && !isTiming(i.key)
  );

  return { fixed, stillOpen, notRechecked, appeared };
}
