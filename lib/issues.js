// Breaks a run's results into *atomic*, individually-identifiable issues so two
// runs of the same site can be compared: which issues are new, which were fixed,
// and which are still outstanding.
//
// This is deliberately finer-grained than the Excel report's issue list, which
// groups (for example) every broken image on a page into one row. For versioning
// we need each broken image to be its own item, otherwise "3 broken images" ->
// "2 broken images" reads as "still broken" instead of "one was fixed".

import { viewportProblems } from './audits.js';
import { SLOW_PAGE_MS, VITALS_THRESHOLDS } from './thresholds.js';
import { crawlKey } from './crawlkey.js';

// Where a site sends a visitor who is not signed in. A temporary redirect there is the account page working.
const LOGIN_PATH_RE = /\/(log-?in|sign-?in|authentication)(?=[/?#]|$)|controller=authentication/i;
const landsOnLogin = (p) => !!p.finalUrl && LOGIN_PATH_RE.test(p.finalUrl);

const MAX_ISSUES = 5000; // safety bound on very large crawls

// Cache-busting query params change every deploy and would make an otherwise
// identical asset look like a brand new issue on each run.
const CACHE_PARAMS = ['v', 'ver', 'version', 't', 'ts', '_', 'cache', 'rev'];

/**
 * In-page checks that were retired, and must stay out of the issue list even
 * when an older crawl still carries them.
 *
 * `p.seo` is stored with the run. Dropping a rule from lib/seorules.js stops the
 * *audit* producing it, but every crawl already in the database still holds the
 * finding — and without this the loop below would happily raise it against a
 * catalogue that no longer knows it, so `ruleFor` would fall back and the
 * dashboard would show "Failed the missing-viewport check" under an "Other"
 * area. A retired check should disappear, not come back wearing a worse name.
 *
 * Why each one went:
 *   missing-viewport      a mobile-rendering concern; the mobile pass reports it
 *   missing-og-title      Open Graph governs share previews, not ranking
 *   missing-og-image      same
 *   missing-twitter-card  same, and X falls back to Open Graph anyway
 */
const RETIRED_SEO_CHECKS = new Set([
  'missing-viewport',
  'missing-og-title',
  'missing-og-image',
  'missing-twitter-card',
]);

/**
 * Statuses that mean "the server refused us", not "the link is broken".
 *
 * A dead link is a 404, a 410, or a connection that fails. These four are the
 * server understanding the request perfectly well and declining it, which for
 * an automated checker almost always means bot protection rather than a URL
 * that no longer exists.
 *
 * Measured, not assumed: a Trustpilot review link on the site this was built
 * against answered 403 to the crawler and 403 again to curl carrying a full
 * Chrome User-Agent — Cloudflare wants a real browser to pass its JavaScript
 * challenge. The same link opens perfectly for a person. Reporting it as broken
 * sends somebody to check a link that was never broken, and worse, it appears
 * in a client's report as a fault on their site when the refusal belongs to a
 * third party they do not control.
 *
 * Judged on the status rather than on a flag set at crawl time, so runs already
 * in the database stop reporting these too.
 *
 *   401  needs a login
 *   403  forbidden — the usual bot block
 *   429  we asked too fast
 *   999  LinkedIn's non-standard refusal
 */
const REFUSED_STATUSES = new Set([401, 403, 429, 999]);
export const linkRefused = (status) => REFUSED_STATUSES.has(Number(status));

/** The first three of a list, then how many more: "a, b, c and 4 more". */
const firstFew = (list) => list.slice(0, 3).join(', ') + (list.length > 3 ? ` and ${list.length - 3} more` : '');

/** Did the crawl find a robots noindex on this page? */
const isNoindex = (p) => !!p && (p.seo || []).some((f) => f.id === 'noindex');

/**
 * A stored finding from the mobile pass, which no longer runs.
 *
 * The check was switched off for everyone (`checks.mobile` in lib/tester.js) and
 * a database that had it on carries its findings for ever otherwise: the
 * check-aware diff would park them in *ongoing* on every future run — open,
 * never re-checked, never clearable — and they would ride into a client's
 * spreadsheet as work nobody can act on. Hidden instead, the way `<img src="">`
 * findings are, so they are neither claimed as repaired nor left hanging.
 *
 * Applied at db.getRunIssues() and nowhere else, because a run cannot produce
 * one any more — `results.mobile` is always empty, so atomicIssues() never
 * reaches the mobile block. That is the difference from isEmptySrcKey below,
 * which has to filter both ends.
 *
 * **Turning the pass back on means deleting this**, or its findings would be
 * generated and then silently swallowed on the way out.
 *
 * Run-level counters are untouched, as they were there: they record what the
 * crawl found at the time, and a past version showing a total higher than the
 * list under it is the honest way round.
 */
export function isRetiredMobileKey(key) {
  return String(key || '').startsWith('mobile|');
}

/**
 * An `<img src="">`, recognised from the issue key it would produce.
 *
 * Not a broken image, and reporting it as one cost a real afternoon: the browser
 * resolves an empty src against the document, so the DOM hands back the page's
 * own URL as the image address and the row reads "Broken image — <this very
 * page>". Seven pages were checked against exactly that and nothing was missing
 * from any of them. It is nearly always a template placeholder that a script
 * fills in on demand.
 *
 * The key such a finding produces is `img|<page>|<page>` — its two halves
 * identical — and that is the whole test. Compared as halves rather than split
 * on `|`, because a URL is allowed to contain one and splitting would shift
 * every later segment. A page reached through a redirect can spell the two sides
 * differently (a trailing slash added), and that falls through to being reported
 * as an ordinary broken image, which is the harmless way for this to be wrong.
 *
 * Exported because the crawl no longer records these (see lib/tester.js) but the
 * database is full of ones recorded before that change, and both ends have to
 * agree: db.getRunIssues hides the stored ones. Without that second half, the
 * first run after this change compares a filtered list against an unfiltered one
 * and reports six of them as *fixed* — a claim that somebody repaired something
 * nobody touched.
 */
export function isEmptySrcKey(key) {
  const k = String(key || '');
  if (!k.startsWith('img|')) return false;
  const rest = k.slice(4);
  const half = (rest.length - 1) / 2;
  return (
    Number.isInteger(half) &&
    half > 0 &&
    rest[half] === '|' &&
    rest.slice(0, half) === rest.slice(half + 1)
  );
}

// The URL a page names as its canonical, or its own when it names none.
function canonicalIdentity(p) {
  const href = p.seoMeta && p.seoMeta.canonical;
  if (href) {
    try {
      return crawlKey(new URL(href, p.url).toString());
    } catch {}
  }
  return crawlKey(p.url || '');
}

function stableUrl(raw) {
  try {
    const u = new URL(raw);
    for (const p of CACHE_PARAMS) u.searchParams.delete(p);
    u.hash = '';
    return u.toString();
  } catch {
    return String(raw || '');
  }
}

// JS errors often embed a line/column, a bundle hash or a timestamp. Strip those
// so the same underlying error matches itself across runs.
function stableMessage(raw) {
  return String(raw || '')
    .replace(/\s+/g, ' ')
    .replace(/\b[0-9a-f]{8,}\b/gi, '<hash>')
    .replace(/:\d+:\d+/g, ':<pos>')
    .replace(/\b\d{10,}\b/g, '<num>')
    .trim()
    .slice(0, 200);
}

/**
 * Everything in an issue's key after `<prefix>|<page>|`, or null when the key
 * does not have that shape.
 *
 * For the grouped tabs, which need the part of a key that names *what* failed —
 * the axe rule in `a11y|<page>|<rule>|<target>`, the message in
 * `js|<page>|<message>`. Neither can be read by position: a URL may contain a
 * pipe, which pushes every later segment along, and an axe target is a CSS
 * selector, where `|` is a legal operator (`[lang|="en"]`), so counting from the
 * end is no safer than counting from the start.
 *
 * So nothing is counted. The page segment was built as `stableUrl(p.url)` from
 * the same `p.url` that is stored as the issue's `url`, so recomputing it gives
 * the middle of the key byte for byte, and the tail is whatever follows it.
 */
export function keyTail(issue) {
  const key = String((issue && issue.key) || '');
  const bar = key.indexOf('|');
  if (bar < 0) return null;
  const head = key.slice(0, bar + 1) + stableUrl((issue && issue.url) || '') + '|';
  return key.startsWith(head) ? key.slice(head.length) : null;
}

/**
 * @returns {Array<{key:string, type:string, url:string, detail:string}>}
 *   `key` is the stable identity used to diff one run against another.
 */
export function atomicIssues(results) {
  const out = [];
  const seen = new Set();
  // A broken-links run reports link problems only. Slow pages in particular
  // would otherwise still surface, because load time is recorded regardless.
  const linksOnly = results && results.mode === 'links';
  // Did this run examine SEO? The per-page findings answer for themselves —
  // `p.seo` only exists when the pass ran — but the site-wide link and sitemap
  // rules below need asking, because they are built from the crawl and would
  // otherwise raise `SEO` findings on a site with SEO switched off. That left
  // the category half-reported, which diffIssues() cannot reason about: it
  // would be told SEO was not checked while SEO issues kept arriving.
  //
  // Absent `checks` means a run recorded before runs carried one, and there the
  // answer is yes — anything else would change what a stored run reports, which
  // is the very mistake this file exists to avoid.
  const seoChecked = !(results && results.checks) || results.checks.seo !== false;
  // Did this run report the page's own quality — broken images, JS errors, slow
  // load, Web Vitals? Design Match does not: it reports the design comparison,
  // and was never asked about the page's scripts or timings.
  //
  // Absent `checks` means a run recorded before this existed, and there the
  // answer is yes — anything else would change what a stored run reports.
  //
  // `Page failed to load` is deliberately outside this. With everything else
  // suppressed, a 404 would otherwise finish the run as PASS with nothing in it.
  const pageAudited = !(results && results.checks) || results.checks.pageAudit !== false;
  // A `mobileCheckedUrls` set sat here, to stop the SEO pass repeating a
  // missing viewport the mobile pass had already reported better. The SEO check
  // is gone — a viewport is a mobile-rendering concern, not a search one — so
  // there is nothing left to de-duplicate against. The mobile pass still raises
  // it, as `Mobile layout`.

  /* The sitemap, as a lookup — and the gate for noindex and nofollow.
   *
   * A noindex tag is not a fault. It is how a site hides a page on purpose, and
   * plenty of pages are meant to be hidden: baskets, thank-you pages, swatch
   * request forms. Raising it on every such page tells somebody their
   * deliberate work is broken.
   *
   * What *is* a fault is the site contradicting itself — sitemap.xml asking
   * search engines to index a page while the page tells them not to. One of the
   * two is wrong, and neither can be guessed at from the other. So these rules
   * fire only for pages the sitemap actually lists.
   *
   * `null` when no sitemap was read, which is different from an empty one: with
   * nothing to compare against there is no contradiction to find, and guessing
   * would put the noise back. See `sitemapKnown` at each use.
   */
  const sitemapKnown = Array.isArray(results.sitemapUrls) && results.sitemapUrls.length > 0;
  const inSitemap = new Set((results.sitemapUrls || []).map(stableUrl));
  const push = (key, type, url, detail) => {
    if (out.length >= MAX_ISSUES || seen.has(key)) return;
    seen.add(key);
    out.push({ key, type, url, detail });
  };

  for (const p of results.pages || []) {
    const pageUrl = stableUrl(p.url);

    if (!p.ok || p.error) {
      push(
        `load|${pageUrl}`,
        'Page failed to load',
        p.url || '',
        p.error ? p.error : `HTTP status ${p.status ?? '?'}`
      );
    }
    if (linksOnly) continue;
    // Everything from here to the end of this loop is the page's own quality.
    // The load status above is not, and stays.
    if (!pageAudited) continue;

    for (const img of p.brokenImages || []) {
      const key = `img|${pageUrl}|${stableUrl(img)}`;
      // Guarded here as well as in the crawl, so a results payload recorded
      // before that change cannot raise one on a re-check.
      if (isEmptySrcKey(key)) continue;
      push(key, 'Broken image', p.url || '', img);
    }
    for (const err of p.jsErrors || []) {
      push(`js|${pageUrl}|${stableMessage(err)}`, 'JavaScript error', p.url || '', String(err).slice(0, 500));
    }
    if ((p.loadMs ?? 0) > SLOW_PAGE_MS) {
      // Keyed on the page alone — the exact millisecond count varies run to run,
      // so including it would report a "fixed" and a "new" issue every time.
      push(`slow|${pageUrl}`, 'Slow load', p.url || '', `Load time ${p.loadMs}ms`);
    }

    // Accessibility. Keyed on rule + element only: axe re-grades impact between
    // releases, and folding that in would retire and re-raise the same problem.
    for (const v of p.a11y || []) {
      push(
        `a11y|${pageUrl}|${v.id}|${v.target}`,
        'Accessibility',
        p.url || '',
        `[${v.impact}] ${v.help} — ${v.target}`
      );
    }

    // SEO. The rule id alone identifies it; the detail carries the specifics,
    // which change (a title gets longer) without the problem being a new one.
    //
    // A page marked noindex reports that and nothing else. Every other SEO check
    // here is about how the page performs in search — its title, its
    // description, its social preview — and the page has been told to stay out
    // of search entirely, so those findings are advice about something that
    // cannot happen. Reporting them buries the one finding that matters under
    // half a dozen that do not.
    //
    // The noindex itself is still raised: whether it is deliberate is exactly
    // the question worth asking about such a page.
    if (isNoindex(p)) {
      // Only when the sitemap asks for this page to be indexed. A hidden page
      // that is also kept out of the sitemap is a site being consistent with
      // itself, and saying "critical" about it is saying the fix is the fault.
      if (sitemapKnown && inSitemap.has(pageUrl)) {
        push(
          `seo|${pageUrl}|noindex`,
          'SEO',
          p.url || '',
          'Listed in sitemap.xml, but the page is marked noindex — the sitemap asks search engines to index it and the page tells them not to'
        );
      }
    } else {
      for (const f of p.seo || []) {
        // A check this build no longer makes. Older crawls still carry it.
        if (RETIRED_SEO_CHECKS.has(f.id)) continue;
        // Same gate, same reason: nofollow on a page nobody asked to have
        // indexed is a deliberate setting, not a fault.
        if (f.id === 'meta-nofollow' && !(sitemapKnown && inSitemap.has(pageUrl))) continue;
        push(`seo|${pageUrl}|${f.id}`, 'SEO', p.url || '', f.detail || f.id);
      }
    }

    // Web Vitals, only in the "poor" band. Keyed on the metric, not its value.
    const v = p.vitals;
    if (v) {
      if (v.lcpRating === 'poor') {
        push(`vitals|${pageUrl}|lcp`, 'Web Vitals', p.url || '', `Largest Contentful Paint ${v.lcp}ms (poor is over ${VITALS_THRESHOLDS.lcp.poor}ms)`);
      }
      if (v.clsRating === 'poor') {
        push(`vitals|${pageUrl}|cls`, 'Web Vitals', p.url || '', `Cumulative Layout Shift ${v.cls} (poor is over ${VITALS_THRESHOLDS.cls.poor})`);
      }
      if (v.inpRating === 'poor') {
        push(`vitals|${pageUrl}|inp`, 'Web Vitals', p.url || '', `Interaction to Next Paint ${v.inp}ms (poor is over ${VITALS_THRESHOLDS.inp.poor}ms)`);
      }
    }
  }

  /* ---------------- Site-wide link and URL checks ----------------
   *
   * Raised here rather than in the in-page audit for two different reasons.
   *
   * A broken internal link cannot be seen from the page holding it: the link
   * looks fine in the markup, and only the status of the page it points at says
   * otherwise. That status is known here and nowhere else.
   *
   * The URL checks could run in the page, but they read nothing from the DOM —
   * they are string tests on an address the crawl already has — so putting them
   * in the browser would ship work across a bridge for no reason. It also means
   * they apply to crawls already in the database rather than only to new ones.
   */

  // Status by normalised URL, so a link can be matched to the page it reaches.
  // Only pages the crawl actually visited are in here: a link to a URL nobody
  // fetched is unknown, not broken, and is deliberately not reported.
  const statusByUrl = new Map();
  for (const p of results.pages || []) {
    if (p && p.url) statusByUrl.set(stableUrl(p.url), p.status ?? null);
  }
  // A run that did not crawl HTTP-checks the page's internal links instead, so
  // those answers go in the same map — see step 2b in lib/tester.js. The rule
  // below cannot tell the two apart, and should not: a link to a page that
  // errors is the same fault whether a crawl visited it or a HEAD found it.
  //
  // Added after the crawl's own entries and only where the crawl had nothing,
  // so on a run that has both, the fetched page wins. It measured the page; this
  // only asked after it.
  for (const l of results.internalLinks || []) {
    if (!l || !l.url) continue;
    const key = stableUrl(l.url);
    if (!statusByUrl.has(key)) statusByUrl.set(key, l.status ?? null);
  }

  for (const p of seoChecked ? results.pages || [] : []) {
    if (!p || !p.url) continue;
    const pageUrl = stableUrl(p.url);
    const links = [...(p.internalLinks || []), ...(p.externalLinks || [])];

    // Broken internal links. Keyed on the page holding the link rather than on
    // the target, because the fix is an edit to this page — and a target linked
    // from nine pages is nine edits, not one.
    //
    // A refusal is not breakage — see REFUSED_STATUSES. A 403 on your own page
    // is a login wall or bot protection doing its job, and a link to it is not
    // a fault to fix.
    const broken = (p.internalLinks || []).filter((l) => {
      const st = statusByUrl.get(stableUrl(l));
      return typeof st === 'number' && st >= 400 && !linkRefused(st);
    });
    if (broken.length) {
      push(
        `seo|${pageUrl}|broken-internal-link`,
        'SEO',
        p.url,
        `${broken.length} internal link(s) point at a page that errors: ` +
          firstFew(broken)
      );
    }

    // Insecure links out of a secure page. Only raised when the page itself is
    // https — on an http site every link being http is the site's protocol, not
    // a per-page fault, and reporting it once per page would bury the real
    // finding, which is that the site has no certificate.
    if (/^https:/i.test(p.url)) {
      const insecure = links.filter((l) => /^http:\/\//i.test(l));
      if (insecure.length) {
        push(
          `seo|${pageUrl}|insecure-http-link`,
          'SEO',
          p.url,
          `${insecure.length} link(s) use http:// from a secure page: ` +
            firstFew(insecure)
        );
      }
    }

    // Nofollow on a link to this same site. Recorded by the crawl (see
    // lib/tester.js) because `rel` is an attribute of the anchor, and by the
    // time a link reaches this file it is only a URL.
    // Only links whose *target* the sitemap asks to have indexed. Nofollow is a
    // normal thing to put on a link deliberately — a basket, a login, a filter
    // — and flagging all of them reports somebody's decisions back at them as
    // faults. The contradiction worth raising is narrower: the sitemap says
    // index this page, and the site refuses to pass it any value.
    const nofollowToIndexed = sitemapKnown
      ? (p.nofollowInternal || []).filter((l) => inSitemap.has(stableUrl(l)))
      : [];
    if (nofollowToIndexed.length) {
      const n = nofollowToIndexed.length;
      push(
        `seo|${pageUrl}|nofollow-internal-link`,
        'SEO',
        p.url,
        `${n} link(s) carry rel="nofollow" but point at pages listed in sitemap.xml: ` +
          firstFew(nofollowToIndexed)
      );
    }

    // Redirects. Two separate faults out of one chain: a hop that is temporary
    // when it should be permanent, and a chain long enough to cost hops. A
    // single 301 is neither, and is correct.
    const chain = p.redirectChain || [];
    if (chain.length) {
      const temporary = chain.filter((h) => h.status === 302 || h.status === 307);
      if (temporary.length && !landsOnLogin(p)) {
        push(
          `seo|${pageUrl}|temporary-redirect`,
          'SEO',
          p.url,
          `Reached through a temporary redirect (${temporary.map((h) => h.status).join(', ')}): ` +
            temporary.map((h) => h.url).slice(0, 2).join(' → ')
        );
      }
      if (chain.length >= 2) {
        push(
          `seo|${pageUrl}|redirect-chain`,
          'SEO',
          p.url,
          `${chain.length} redirects before this page answered: ` +
            [...chain.map((h) => h.url), p.url].slice(0, 4).join(' → ')
        );
      }
    }

    // URL hygiene, read from the path only. The query string is where
    // underscores and capitals are normal — an id or a signed token — and
    // flagging those would be noise on every faceted listing on the site.
    //
    // Skipped entirely in a broken-links run. Everything above this point is
    // about a link and belongs in that mode; these three are pure
    // search-appearance notices with no link involved, and a mode the product
    // describes as "link problems only" must not raise them. The per-page loop
    // makes the same distinction at the top of this function.
    if (linksOnly) continue;

    let path = '';
    try {
      path = new URL(p.url).pathname;
    } catch {
      path = '';
    }
    if (path.includes('_')) {
      push(`seo|${pageUrl}|url-underscore`, 'SEO', p.url, `The URL path contains an underscore: ${path}`);
    }
    // Uppercase-in-path and over-long-URL checks sat here. Removed: this tab is
    // scoped to what Semrush's Site Audit reports, and neither is one of its
    // checks. The underscore notice above is, so it stays.
  }

  /* ---------------- sitemap.xml against reality ----------------
   *
   * Only when the sitemap was actually read. `null` means no sitemap, an
   * unreachable one, or a run from before the crawl recorded this — and on a
   * null the checks stay silent rather than reporting every page as orphaned,
   * which is what "compare against an empty list" would do.
   */
  if (seoChecked && Array.isArray(results.sitemapUrls) && results.sitemapUrls.length) {
    const declared = new Map();
    for (const u of results.sitemapUrls) declared.set(stableUrl(u), u);

    // Every crawled page that anything links to. Built from the links rather
    // than from the crawl order: a page is reachable because something points
    // at it, and the entry URL is reachable by definition.
    const linkedTo = new Set([stableUrl(results.startUrl || '')]);
    for (const p of results.pages || []) {
      for (const l of (p && p.internalLinks) || []) linkedTo.add(stableUrl(l));
    }

    const crawled = new Map();
    for (const p of results.pages || []) {
      if (p && p.url) crawled.set(stableUrl(p.url), p);
    }

    // A crawl that ran out of links rather than Max pages reached everything the site links to.
    const crawlComplete = results.crawlLimit > 1 && results.crawlCapped === false;
    const reached = new Set();
    for (const p of results.pages || []) {
      if (!p || !p.url) continue;
      reached.add(crawlKey(p.url));
      if (p.finalUrl) reached.add(crawlKey(p.finalUrl));
      for (const l of p.internalLinks || []) reached.add(crawlKey(l));
    }
    if (results.startUrl) reached.add(crawlKey(results.startUrl));
    const startHost = (() => {
      try {
        return new URL(results.startUrl).hostname;
      } catch {
        return '';
      }
    })();

    for (const [key, original] of declared) {
      const page = crawled.get(key);

      // The same finding for a sitemap entry the crawl never reached: with the crawl complete, nothing links to it.
      if (!page && crawlComplete && !reached.has(crawlKey(original))) {
        let sameHost = false;
        try {
          sameHost = new URL(original).hostname === startHost;
        } catch {}
        if (sameHost) {
          push(
            `seo|${key}|orphan-page`,
            'SEO',
            original,
            'Listed in sitemap.xml but nothing on the site links to it, so the crawl never reached it'
          );
        }
      }

      // Orphan: the sitemap asks for it to be indexed, yet no page on the site
      // links to it. Judged only for pages the crawl reached — a sitemap entry
      // nobody fetched might be linked from a page beyond the page budget, and
      // calling that orphaned would be a finding about the budget rather than
      // about the site.
      //
      // Noindex pages are skipped. Such a page being unlinked is consistent
      // with hiding it, and the thing genuinely wrong — the sitemap listing a
      // page the page itself refuses — is already reported by the `noindex`
      // rule. Two rows for one page, where one of them is a consequence of the
      // other, is how the real finding gets scrolled past.
      if (page && !linkedTo.has(key) && !isNoindex(page)) {
        push(
          `seo|${key}|orphan-page`,
          'SEO',
          page.url,
          'Listed in sitemap.xml but no crawled page links to it'
        );
      }

      // Wrong URL in the sitemap: it errors or it redirects. Either way the
      // file asks search engines to index something the site will not serve as
      // listed.
      //
      // The noindex case used to be a third branch here and was moved out: the
      // `noindex` rule now owns it, gated on this same sitemap membership, and
      // carries advice written for that specific contradiction. Two rules
      // reporting one fault is one row too many on a client's report.
      if (page) {
        // A refused status is skipped here too, for the same reason it is
        // skipped everywhere else: 401, 403 and 429 mean the server understood
        // and declined, which on a page like /login or /my-account is the page
        // working as intended. Those URLs arguably should not be in a sitemap at
        // all, but "answers HTTP 403" reads as breakage and is not.
        const refused = linkRefused(page.status);
        const reason =
          typeof page.status === 'number' && page.status >= 400 && !refused
            ? `answers HTTP ${page.status}`
            : typeof page.status === 'number' && page.status >= 300 && page.status < 400
              ? `redirects (HTTP ${page.status})`
              : !refused && (page.redirectChain || []).length
                ? 'redirects before it answers'
                : null;
        if (reason) {
          push(`seo|${key}|sitemap-bad-url`, 'SEO', page.url, `Listed in sitemap.xml but ${reason}`);
        }
      }
    }
  }

  // Hreflang return tags. The in-page audit can see that a set names bad codes
  // or never names its own page; it cannot see whether the page at the other end
  // points back, because that is a different page. Hreflang only works when the
  // pairing is mutual, so a one-sided declaration is discarded wholesale.
  const altsByUrl = new Map();
  for (const p of results.pages || []) {
    if (p && p.url && p.seoMeta && Array.isArray(p.seoMeta.hreflang)) {
      altsByUrl.set(stableUrl(p.url), p.seoMeta.hreflang);
    }
  }
  for (const [from, alts] of altsByUrl) {
    const oneSided = [];
    for (const a of alts) {
      const target = stableUrl(a.href);
      if (target === from) continue; // the self-reference, not a pairing
      const back = altsByUrl.get(target);
      // Only judge pages the crawl actually visited. A translation on another
      // host, or one outside the page budget, was never fetched — its tags are
      // unknown, and "unknown" must not be reported as "missing".
      if (!back) continue;
      if (!back.some((b) => stableUrl(b.href) === from)) oneSided.push(a.href);
    }
    if (oneSided.length) {
      const page = (results.pages || []).find((p) => p && p.url && stableUrl(p.url) === from);
      push(
        `seo|${from}|hreflang-no-return`,
        'SEO',
        (page && page.url) || from,
        `${oneSided.length} hreflang target(s) do not point back: ` + oneSided.slice(0, 3).join(', ')
      );
    }
  }

  // Duplicate titles, descriptions and H1s. Unlike everything above, these
  // cannot be seen from inside a single page — a title is only a duplicate
  // relative to another page — so they are raised here, where the whole crawl is
  // in hand, rather than in the in-page audit.
  //
  // Raised once per page in the clash rather than once per clash: each page
  // needs its own fix, and keying on the page means correcting one of three
  // reads as one issue fixed and two still open, instead of the whole group
  // disappearing the moment anybody touches it.
  //
  // What the pages share is deliberately not in the key. Rewording a shared
  // title to another shared title has not fixed anything, and keying on the text
  // would report it as one issue fixed and one raised.
  for (const [ruleId, field, what] of [
    ['duplicate-title', 'title', 'Title'],
    ['duplicate-description', 'description', 'Meta description'],
  ]) {
    // Case and spacing differences are not what anyone means by a different
    // title, so they are normalised away before comparing.
    const byValue = new Map();
    for (const p of results.pages || []) {
      // `seo` is null unless the SEO pass actually ran on that page, and an
      // absent value is already reported by its own missing-* rule — counting
      // it here would raise a second issue for the same empty field.
      if (!p || p.seo == null || !p.seoMeta) continue;
      // A page reached through a redirect is not a duplicate of the page it
      // redirects to — it *is* that page. The crawl records the URL it asked
      // for (lib/tester.js) while the title and meta come from whatever finally
      // answered, so /Widgets 301ing to /widgets is stored as a 200 carrying
      // /widgets's exact metadata. Grouped naively that reads as two pages
      // sharing a title, and reports a correctly-configured redirect as a
      // critical duplicate — telling somebody to fix the thing that is already
      // the fix.
      if ((p.redirectChain || []).length) continue;
      // Noindex pages take no part in duplicate groups, in either direction:
      // they are not reported as duplicates themselves, and they do not make
      // another page a duplicate. A page kept out of the index cannot compete
      // with anything, so counting it as competition is a finding about a race
      // it was never entered in.
      if (isNoindex(p)) continue;
      const value = String(p.seoMeta[field] || '').replace(/\s+/g, ' ').trim();
      if (!value) continue;
      const key = value.toLowerCase();
      const group = byValue.get(key);
      if (group) group.push(p);
      else byValue.set(key, [p]);
    }

    for (const all of byValue.values()) {
      // URLs that name the same canonical are one page to a search engine, so they cannot compete with each other.
      const byIdentity = new Map();
      for (const p of all) {
        const id = canonicalIdentity(p);
        if (!byIdentity.has(id)) byIdentity.set(id, p);
      }
      const group = [...byIdentity.values()];
      if (group.length < 2) continue;
      for (const p of group) {
        const others = group.filter((o) => o !== p);
        const value = String(p.seoMeta[field] || '').replace(/\s+/g, ' ').trim();
        push(
          `seo|${stableUrl(p.url)}|${ruleId}`,
          'SEO',
          p.url || '',
          `${what} "${value.slice(0, 80)}${value.length > 80 ? '…' : ''}" is also used on ` +
            `${others.length} other page${others.length === 1 ? '' : 's'}: ` +
            firstFew(others.map((o) => o.url || ''))
        );
      }
    }
  }

  // Mobile layout. The overflow amount shifts a pixel or two between runs, so
  // the key is the page and the kind of problem, never the measurement.
  //
  // Tap-target sizes are measured and reported in the spreadsheet, but they are
  // deliberately not raised as issues: the check fails anything under 24px in
  // *either* direction, which flags a full-width banner link that happens to be
  // 20px tall. WCAG 2.2's own rule exempts an undersized target with enough
  // clear space around it, and without that exemption the finding is mostly
  // noise — eight of them on one page drowned the two that mattered.
  // Sideways scroll is per page and stays per page: templates differ, and one
  // overflowing says nothing about the next.
  for (const m of results.mobile || []) {
    if ((m.overflowPx || 0) > 0) {
      push(
        `mobile|${stableUrl(m.url)}|overflow`,
        'Mobile layout',
        m.url || '',
        `Page scrolls sideways by ${m.overflowPx}px at ${m.viewportWidth}px` +
          (m.widest ? ` — widest element is ${m.widest.selector} at ${m.widest.width}px` : '')
      );
    }
  }

  // The viewport tag lives in the template's <head>, so every page carries the
  // same one — reporting it per page turns one setting into one issue per page
  // crawled, which is the repetition that got tap targets dropped. Grouped by
  // the tag itself rather than by page, so a page whose tag genuinely differs
  // still gets its own issue instead of hiding behind the majority.
  // Keyed on the problem alone. The tag's text is deliberately *not* in the key:
  // it would mean adding a harmless directive retires every viewport issue on
  // the site and raises them again as new, when nothing about them changed.
  // Keyed this way, a zoom lock that survives a tag rewrite reads as still open,
  // and only actually removing it reads as fixed.
  const byProblem = new Map();
  for (const m of results.mobile || []) {
    const problems =
      m.hasViewportMeta === false
        ? [{ id: 'viewport-missing', detail: 'No viewport meta tag, so the page cannot scale to the screen' }]
        : viewportProblems(m.viewportContent);
    for (const p of problems) {
      if (!byProblem.has(p.id)) byProblem.set(p.id, { detail: p.detail, urls: [], tags: new Set() });
      const entry = byProblem.get(p.id);
      entry.urls.push(m.url || '');
      entry.tags.add(m.viewportContent || '');
    }
  }
  for (const [id, { detail, urls, tags }] of byProblem) {
    // The page count goes in the detail, never the key — a crawl that reaches
    // one page more must not retire the issue and raise it again as new.
    const where =
      urls.length > 1
        ? ` (on all ${urls.length} pages checked${tags.size > 1 ? ', though the tag itself differs between them' : ''})`
        : '';
    push(`mobile|viewport|${id}`, 'Mobile layout', urls[0] || results.startUrl || '', detail + where);
  }

  // Certificate. One issue for the site, not per page.
  if (results.tls && !results.tls.ok) {
    push(`tls|${results.tls.subject || 'cert'}`, 'Certificate', results.startUrl || '', results.tls.detail);
  }

  for (const f of results.functionality || []) {
    if (f.status === 'fail') {
      push(`func|${f.name}`, 'Functionality failure', '', f.detail || '');
    }
  }

  // Built by the run from the design comparison; see designIssueList in lib/designdoc.js.
  for (const d of (results.visual && results.visual.issues) || []) push(d.key, d.type, d.url, d.detail);

  for (const l of results.externalLinks || []) {
    if (!l.ok && !linkRefused(l.status)) {
      // The referring pages are part of the detail, not the key: a link stays
      // the same broken link even when another page starts pointing at it.
      const from = l.foundOn || [];
      push(
        `ext|${stableUrl(l.url)}`,
        'Broken external link',
        l.url || '',
        `Returned status ${l.status ?? 'ERR'}` +
          (from.length ? `. Linked from: ${firstFew(from)}` : '')
      );
    }
  }

  return out;
}

/* ---------------- What a run examined ----------------
 *
 * Every issue key starts with a prefix naming what produced it, so the category
 * a finding belongs to is already in the key and does not have to be guessed
 * from its type. (Type would not work: `SEO` covers both the per-page findings,
 * which follow the SEO switch, and the site-wide link and sitemap rules.)
 */
const CATEGORY_BY_PREFIX = {
  // Did the page answer at all. On in every mode, because every mode loads a
  // page — and because a dead page must never finish as a pass, even in a mode
  // that reports nothing else about it.
  load: 'crawl',
  // The page's own quality. Split out from `crawl` when Design Match arrived:
  // that mode reports the design comparison and was never asked about the
  // page's images, scripts or timings.
  img: 'pageAudit',
  js: 'pageAudit',
  slow: 'pageAudit',
  vitals: 'pageAudit',
  // The switchable categories.
  a11y: 'a11y',
  seo: 'seo',
  ext: 'external',
  mobile: 'mobile',
  tls: 'ssl',
  func: 'func',
  design: 'design',
};

/** The category an issue key belongs to, or null if its prefix is unknown. */
export function issueCategory(key) {
  const k = String(key || '');
  const cut = k.indexOf('|');
  if (cut < 1) return null;
  return CATEGORY_BY_PREFIX[k.slice(0, cut)] ?? null;
}

/**
 * Did a run examine this category?
 *
 * `checks` absent — a run recorded before runs carried one — means *everything*,
 * which is how every run before that change actually behaved: both live modes
 * ran all five. Assuming otherwise would rewrite what past versions reported.
 *
 * An unknown prefix also answers yes. A category nobody has taught this file
 * about should behave exactly as it did before, not silently stop being
 * comparable.
 */
// Design findings only became issues later: a run that did not say it compared the design did not raise them.
const examined = (checks, category) =>
  category === 'design' ? !!(checks && checks.design) : !checks || category == null || checks[category] !== false;

/**
 * Compare two atomic issue lists (previous run vs current run).
 *
 * `opts.prevChecks` / `opts.currChecks` are the `checks` each run recorded. Both
 * optional, and omitting them gives the plain key comparison this used to be —
 * which is what the callers that have no run context still want.
 *
 * With them, a category only produces a verdict when *both* runs looked at it:
 *
 *   - missing now, but this run never checked that category → not fixed
 *   - present now, but the last run never checked it        → not new
 *
 * Both directions, and the second matters as much as the first. A category
 * switched on today reports findings that were newly *discovered*, not newly
 * *introduced*, and counting them as regressions inflates the alert exactly as
 * badly as a false repair deflates it. Either way the finding is open and is not
 * a change since the last version, which is what `ongoing` already means.
 *
 * This is the guard that makes a mode running less than everything safe to
 * offer. Without it, moving a site to SEO Testing reports its whole
 * accessibility backlog as repaired, and moving it back reports the lot as new.
 */
export function diffIssues(prevIssues, currIssues, opts = {}) {
  const { prevChecks = null, currChecks = null } = opts;
  const prev = new Map((prevIssues || []).map((i) => [i.key, i]));
  const curr = new Map((currIssues || []).map((i) => [i.key, i]));

  const added = [];
  const fixed = [];
  const ongoing = [];

  for (const [key, issue] of curr) {
    if (prev.has(key)) ongoing.push(issue);
    else if (examined(prevChecks, issueCategory(key))) added.push(issue);
    else ongoing.push(issue);
  }
  for (const [key, issue] of prev) {
    if (curr.has(key)) continue;
    if (examined(currChecks, issueCategory(key))) fixed.push(issue);
    else ongoing.push(issue);
  }

  return { added, fixed, ongoing };
}

/* ---------------- Versions ---------------- */

// Two parts, counting in tenths: 0.1, 0.2 … 0.9, 1.0, 1.1. The third component
// a semver carries has no meaning here — nothing releases against these numbers,
// they only put a run's history in order — and 1.0.11 reads as "eleventh patch
// of 1.0" when all it ever meant was "the twelfth run". The trailing `(\.\d+)?`
// accepts the old three-part numbers so a database that has not been through the
// renumbering migration still moves forward instead of restarting at 0.1.
const VERSION_RE = /^(\d+)\.(\d+)(?:\.\d+)?$/;
export const FIRST_VERSION = '0.1';

/**
 * Next version after `prev`. Every run gets its own version; `bump` says how far
 * to move — 'patch' for an ordinary re-test, 'major' when you've shipped
 * something bigger and want the history to show it. 'minor' is a synonym for
 * 'patch': one step is all there is between whole numbers.
 */
export function nextVersion(prev, bump = 'patch') {
  const m = VERSION_RE.exec(String(prev || ''));
  if (!m) return FIRST_VERSION;
  const [, major, minor] = m.map(Number);
  if (bump === 'major') return `${major + 1}.0`;
  // .9 is the last stop before the next whole number, so 0.9 → 1.0 rather than
  // 0.10 — which would sort after 0.9 as a number but before it as text, and is
  // the run of digits the two-part scheme exists to avoid.
  return minor >= 9 ? `${major + 1}.0` : `${major}.${minor + 1}`;
}
