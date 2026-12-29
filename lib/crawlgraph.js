// The crawl as a graph: how one page is identified, and how far it sits from
// the entry page.
//
// `pageKey` and `samePage` lived in server.js and were moved here unchanged.
// They belong next to the depth walk because both answer the same question —
// "are these two URLs the same page?" — and a second, subtly different spelling
// of that answer would put a page in the table at one depth and its incoming
// links on another.

/** One page's identity. A trailing slash and a `#section` are the same page to
 *  a crawler and to a reader, so they have to be the same key here: the link
 *  `/contact-us/` found in a nav and the crawled URL `/contact-us` are one
 *  page, and counting them as two would break every tally built on this. */
export function pageKey(raw) {
  try {
    const u = new URL(String(raw));
    u.hash = '';
    u.pathname = u.pathname.replace(/\/+$/, '') || '/';
    return u.toString();
  } catch {
    return String(raw || '').replace(/\/+$/, '');
  }
}

export const samePage = (a, b) => pageKey(a) === pageKey(b);

/**
 * What a grouped tab's page row needs beside its issue — whether the page itself
 * loaded, and how much else is wrong with it — for every page of a run at once.
 *
 * Returns a lookup rather than taking one URL, because it used to take one: each
 * issue scanned all of the run's pages for its status and all of its issues for
 * the count. On a 1,000-page crawl with 3,191 site-audit issues that was sixteen
 * million URL parses and a minute of CPU per request — and Node is one thread,
 * so for that minute the API answered nothing else, including tabs that had only
 * 28 issues of their own. Indexed once, the same answers take milliseconds.
 *
 * Same answers exactly: a page is matched with pageKey, as samePage matches it,
 * and where two stored pages share a key the first one wins, as `find` did.
 *
 * `httpStatus` rather than `status`: an issue already carries a `status`, and on
 * an issue that word means pass/fail, not 200. A pruned payload leaves it null.
 */
export function pageFactsIndex(results, allIssues) {
  const statusByPage = new Map();
  for (const page of (results && results.pages) || []) {
    const key = pageKey(page.url);
    if (!statusByPage.has(key)) statusByPage.set(key, page.status ?? null);
  }
  const issuesByPage = new Map();
  for (const issue of allIssues || []) {
    if (!issue.url) continue;
    const key = pageKey(issue.url);
    issuesByPage.set(key, (issuesByPage.get(key) || 0) + 1);
  }
  return (url) => {
    const key = pageKey(url);
    return {
      httpStatus: statusByPage.has(key) ? statusByPage.get(key) : null,
      issueCount: issuesByPage.get(key) || 0,
    };
  };
}

/* Crawl depth — how many clicks from the entry page.
 *
 * The crawler does not record this. It does record every internal link it found
 * on every page it visited, and that is the same graph the depth is a distance
 * in, so the number is derived here rather than stored. The practical win is
 * that runs already in the database get a depth column without being re-crawled;
 * the honest cost is stated below.
 *
 * Breadth-first, level by level, so the first depth a page is reached at is the
 * shortest one — which is what "3 clicks from the homepage" means. A page
 * already in the map is never revisited, which is also what stops a site's own
 * navigation (every page linking back to every other) from looping forever.
 *
 * Two limits worth naming, because both make a page read *deeper* than it is
 * and neither can be fixed from the stored crawl:
 *
 *   - Distance is measured inside the crawled set. If the crawl stopped at its
 *     page cap, the two-click route to a page may run through a page that was
 *     never visited, and the shortest surviving route is longer.
 *   - Only links the crawler could see count. A menu built at runtime by
 *     JavaScript the crawler did not execute is not in the graph.
 *
 * Pages the walk never reaches are absent from the map rather than set to some
 * large number. The caller renders that as "unknown", which is true — an
 * invented depth would read as fact.
 */
export function crawlDepths(pages, startUrl) {
  const depths = new Map();
  if (!Array.isArray(pages) || !pages.length) return depths;

  // Only crawled pages are nodes. A link to a page that was never visited has
  // no row in the table, so giving it a depth would describe something the
  // reader cannot see — and it would not have outgoing links to walk from.
  const byKey = new Map();
  for (const p of pages) {
    if (p && p.url) byKey.set(pageKey(p.url), p);
  }

  // The entry URL first, then the first page actually crawled. They differ
  // whenever the start URL redirected — `http://x.test` landing on
  // `https://x.test/` is the ordinary case — and the crawl records where it
  // arrived, not where it was pointed. Without the fallback, every page on such
  // a run would come back unknown.
  const root = [pageKey(startUrl), pageKey(pages[0] && pages[0].url)].find((k) => byKey.has(k));
  if (!root) return depths;

  depths.set(root, 0);
  let frontier = [root];
  let depth = 0;

  while (frontier.length) {
    depth++;
    const next = [];
    for (const key of frontier) {
      const page = byKey.get(key);
      for (const link of (page && page.internalLinks) || []) {
        const linkKey = pageKey(link);
        if (!byKey.has(linkKey) || depths.has(linkKey)) continue;
        depths.set(linkKey, depth);
        next.push(linkKey);
      }
    }
    frontier = next;
  }

  return depths;
}
