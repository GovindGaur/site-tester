// Core testing engine.
// Crawls a site (same-origin), records HTTP status + load time for every page,
// detects broken images and JS console errors, then runs a set of generic
// e-commerce functionality tests (search, product page, add-to-cart, cart).
//
// It reports progress through the `emit(event, payload)` callback so the server
// can stream results to the browser live.

import { chromium } from 'playwright';
import {
  auditAccessibility,
  auditSeo,
  auditMobilePage,
  readVitals,
  checkLinksConcurrently,
  VITALS_INIT_SCRIPT,
  A11Y_PAGE_BUDGET,
  mobileTargets,
  viewportProblems,
  MOBILE_VIEWPORT,
  MOBILE_UA,
} from './audits.js';
import { checkCertificate } from './tls.js';
import { Trace, watchNetwork } from './evidence.js';
// The crawl's stored page shot, the on-demand pinpointed shot, the Compare
// capture and the Compare pane's live frame hide overlays the same way, so a
// consent banner never covers one but not the other. See lib/gates.js.
import { HIDE_OVERLAYS } from './gates.js';
import { crawlKey } from './crawlkey.js';
import { SLOW_PAGE_MS, SLOW_TTFB_MS } from './thresholds.js';

const SKIP_LINK_RE = /^(mailto:|tel:|javascript:|#|data:)/i;

/**
 * What of auditSeo()'s return is kept on the stored page record.
 *
 * Named and exported so it can be tested, which is the whole point: this used to
 * be an inline object literal listing its fields one by one, and when the audit
 * grew an `hreflang` field the literal was not updated. The cross-page
 * hreflang-no-return rule in lib/issues.js reads exactly that field, so it was
 * dead on every real crawl — while its unit tests passed, because they hand-buil
 * a seoMeta shaped the way the audit returns it rather than the way the crawler
 * stores it. A projection nobody can test is a place for findings to go missing
 * silently.
 *
 * Deliberately still an explicit list rather than a spread: `findings` and
 * `error` are handled separately, and spreading would put the whole findings
 * array into every page's meta and into the stored payload.
 */
export function seoMetaFrom(seo) {
  return {
    title: seo.title,
    description: seo.description,
    h1: seo.h1,
    h1Count: seo.h1Count,
    canonical: seo.canonical,
    markup: seo.markup,
    hreflang: seo.hreflang,
  };
}

/** The keys seoMetaFrom carries. Exported for the test that checks this
 *  projection has not fallen behind what auditSeo() returns. */
export const SEO_META_KEYS = [
  'title',
  'description',
  'h1',
  'h1Count',
  'canonical',
  'markup',
  'hreflang',
];
const ASSET_EXT_RE = /\.(pdf|zip|rar|jpe?g|png|gif|webp|svg|mp4|mp3|avi|mov|css|js|ico|woff2?|ttf|eot|xml|json|csv|xlsx?|docx?)($|\?)/i;

// Per-run scratch data that must NOT end up in the `results` payload (which is
// streamed to the browser and POSTed back for the Excel report). Keyed by the
// results object so it's collected with the run.
const runCache = new WeakMap();
function cacheFor(results) {
  let c = runCache.get(results);
  if (!c) {
    c = {};
    runCache.set(results, c);
  }
  return c;
}

function normalizeUrl(raw) {
  let u = (raw || '').trim();
  if (!u) throw new Error('No URL provided');
  if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
  const parsed = new URL(u);
  parsed.hash = '';
  return parsed;
}

export const canonical = crawlKey;

// How much of the site a run covers.
//   full          — crawl up to maxPages, then the whole functionality suite
//   single        — just the entered URL, with only the checks that page needs
//   functionality — load the entry page for its links, then the whole suite
//   seo           — crawl like a full run, but only the SEO-group test after it
//   page          — one page, audited; no crawl and no functionality suite
//   links         — crawl like a full run, but report only link problems
export const MODES = ['full', 'single', 'functionality', 'seo', 'page', 'links'];

// What a *site* may be set to, which is narrower than what the engine can run.
// Three of the six modes above are engine-only, for related reasons.
//
// `single` has no caller at all now. Manual QA used to run a page QA pass on it
// while it also did an automated Figma comparison; that comparison became the
// Design Match site mode, and the screen kept only the halves a person does —
// looking at the design beside the page, and pinning comments. Nothing left
// calls `runTests({ singlePage: true })`.
//
// It stays for the same reason `links` does, below: runs recorded while Compare
// did carry `mode: 'single'` in their stored results, and resolveMode still has
// to answer for them. Said plainly rather than left looking load-bearing — a
// comment claiming a caller that does not exist is worse than no comment.
//
// `links` was a site setting and is not any more. It could never report anything
// a full crawl misses — every `linksOnly` branch in this file and in
// lib/issues.js subtracts work, none adds a finding — and Full Crawl already
// checks internal and external links, so nothing was lost by removing it.
//
// Switching a site into or out of it also wrecked the version diff, which is no
// longer true of any mode: a run now records what it examined (`checks` in
// runTests) and diffIssues() refuses to call a category fixed or regressed
// unless both runs looked at it. That is what makes `seo` safe to offer as a
// site mode when `links` was not.
//
// It stays an engine mode because runs recorded while it existed carry
// `mode: 'links'` in their stored results: lib/issues.js still reads that to
// rebuild their issue list, and the Crawled Pages Reaudit button replays those
// pages through `auditOnePage({ linksOnly })`. Dropping the engine path would
// change what those old runs report, which is the same false-fixed flood this
// removal exists to prevent.
//
// Kept as its own list rather than derived from MODES, so adding a future engine
// mode does not silently become something every site can be set to.
export const SITE_MODES = ['full', 'functionality', 'seo', 'page'];

/* ---------------- Catalogue of what gets tested ----------------
 *
 * The built-in suite, in the order it runs. The runner takes its list straight
 * from here, so what the backoffice advertises and what actually executes stay
 * the same thing. `name` mirrors the name each test reports in its result.
 * (Function declarations hoist, so referencing them up here is fine.)
 */
export const BUILTIN_TESTS = [
  { fn: testHomepage, name: 'Homepage loads', group: 'Structure',
    what: 'Fetches the entry URL and checks it returns HTTP 200 with a non-empty <title>.' },
  { fn: testCookieConsent, name: 'Cookie consent banner', group: 'Structure',
    what: 'Looks for a cookie/GDPR consent banner. Skips if the site has none.' },
  { fn: testNavigation, name: 'Main & mega-menu links', group: 'Structure',
    what: 'Follows every header and mega-menu link and reports any that 404 or error.' },
  { fn: testSearch, name: 'Product search', group: 'Catalogue',
    what: 'Types a real product name into the site search and checks results come back.' },
  { fn: testProductFilters, name: 'Product filters (faceted search)', group: 'Catalogue',
    what: 'Applies a filter on a listing page and checks the product grid responds.' },
  { fn: testProductAddToCart, name: 'Product page + Add to cart', group: 'Purchase',
    what: 'Opens a product, clears any overlay, chooses required options, adds to cart and confirms the cart changed.' },
  { fn: testCartPage, name: 'Cart page reachable', group: 'Purchase',
    what: 'Loads the cart/basket page and checks it renders.' },
  { fn: testCheckout, name: 'Checkout page reachable', group: 'Purchase',
    what: 'Puts an item in the cart, then checks checkout loads rather than bouncing to an empty cart.' },
  { fn: testPaymentGateway, name: 'Payment gateway on checkout', group: 'Purchase',
    what: 'On the checkout/order page, reports which payment providers are offered, whether their scripts and card fields actually load, and whether the page is running the gateway\'s live or test credentials. It never enters card details and never places an order, so it fails only for what a shopper would hit too: a provider that is down, or test credentials on a production domain (a checkout that takes no money).' },
  { fn: testNewsletter, name: 'Newsletter subscription', group: 'Forms',
    what: 'Submits a test address to the newsletter form and checks the site responds.' },
  { fn: testContactPage, name: 'Contact page + form', group: 'Forms',
    what: 'Finds the contact page and confirms a form with input fields is present.' },
  { fn: testAccountLogin, name: 'Login / account page', group: 'Forms',
    what: 'Finds the login page and confirms email and password fields are present.' },
  { fn: testRobotsSitemap, name: 'robots.txt & XML sitemap', group: 'SEO',
    what: 'Checks robots.txt exists and that the XML sitemap it points to is reachable.' },
];

/**
 * Which of the built-in suite a mode runs.
 *
 * Exported and pure so it can be asserted on directly: this lived as a chain of
 * branches inside runTests, and `page` shipped without one — so it fell through
 * to the full twelve while the run recorded `checks.func === false`. A run that
 * records one thing and does another is the worst of both outcomes: the tests
 * cost their time, and the next full run reads their absence as twelve findings
 * repaired. A mode missing from here now returns the whole suite loudly rather
 * than quietly, and test/site-modes.test.js pins every mode's answer.
 *
 * `single` is absent on purpose: it detects what the page is before choosing,
 * which needs the browser. runTests keeps that branch to itself.
 *
 * SEO mode is selected by group rather than by name so it cannot drift — add
 * another SEO-group test to the catalogue and that mode picks it up. Whether
 * robots.txt exists and its sitemap resolves is SEO's first question, and
 * dropping it to keep "no functionality tests" literal would leave the mode
 * unable to answer it.
 */
export function builtinTestsForMode(mode) {
  if (mode === 'seo') return BUILTIN_TESTS.filter((t) => t.group === 'SEO');
  // A page is not a shop: these tests are about a site, and this mode is one URL.
  if (mode === 'page') return [];
  // Link problems only, by definition.
  if (mode === 'links') return [];
  return BUILTIN_TESTS;
}

// The runner works from the bare functions, so this is how a crash still gets
// reported under the name the catalogue advertises rather than the function's.
const BUILTIN_TEST_NAMES = new Map(BUILTIN_TESTS.map((t) => [t.fn, t.name]));

// Checks applied to every page the crawler visits, rather than once per site.
// Each finding here becomes one atomic issue — see lib/issues.js.
export const PAGE_CHECKS = [
  { name: 'Page failed to load', what: 'The page returned a non-OK HTTP status or threw a navigation error. Confirmed with a second attempt before being reported, so a momentary blip is not recorded as a regression.' },
  { name: 'Broken image', what: 'An <img> on the page failed to load.' },
  { name: 'JavaScript error', what: 'The page raised an uncaught JavaScript error in the console.' },
  { name: 'Slow load', what: `The page took longer than ${SLOW_PAGE_MS}ms to load.` },
  { name: 'Broken external link', what: 'A link to another domain returned an error status, reported with the pages that link to it. Only run when "External links" is enabled on the site.' },
  { name: 'Accessibility', what: 'A WCAG 2.1 A/AA violation found by axe-core. Only serious and critical findings are raised individually; the rest are counted. Only run when "Accessibility" is enabled on the site.' },
  { name: 'SEO', what: 'A missing or malformed title, meta description, H1, canonical link (including one on another host), hreflang set or image alt text; "Lorem ipsum" placeholder text; and sitemap.xml pages nothing on the site links to. Only run when "SEO" is enabled on the site.' },
  { name: 'Web Vitals', what: 'Largest Contentful Paint or Cumulative Layout Shift in Google\'s "poor" band. Measured on every crawled page.' },
  { name: 'Certificate', what: 'The HTTPS certificate is untrusted, expired, or expires within 7 days. Only run when "SSL" is enabled on the site.' },
  // 'Mobile layout' was here — sideways scrolling and viewport faults, found by
  // a second phone-sized visit. The check is switched off for everyone (see
  // `checks.mobile` in runTests), and this list is what the All test cases panel
  // advertises the tool as doing, so it must not promise a pass that no longer
  // runs.
];

// `singlePage` is the original boolean option; it stays supported so existing
// callers and saved sites keep working.
export function resolveMode(mode, singlePage = false) {
  if (mode && MODES.includes(mode)) return mode;
  return singlePage ? 'single' : 'full';
}

// A functionality result's status, as a live-log severity.
const FUNC_LOG_LEVEL = { pass: 'ok', skip: 'warn', fail: 'error' };

// The browsing context every measured page load happens in. Extracted so a run
// and a single-page recheck cannot drift apart: the user agent decides what the
// server sends back, the viewport decides what "above the fold" means to the
// mobile and layout checks, and the vitals script has to be installed before
// navigation or LCP is simply never reported. A recheck built on a slightly
// different context would produce a slightly different page and invite somebody
// to read the difference as a change to their site.
async function newAuditContext(browser) {
  const context = await browser.newContext({
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) SiteTester/1.0 (+automated-qa)',
    ignoreHTTPSErrors: true,
    viewport: { width: 1366, height: 900 },
  });
  context.setDefaultTimeout(25000);
  context.setDefaultNavigationTimeout(35000);
  // Web Vitals observers have to exist before the page starts loading, so they
  // are installed context-wide rather than per navigation.
  await context.addInitScript(VITALS_INIT_SCRIPT);
  return context;
}

/**
 * Visit one URL the way a run visits it, and return the same page record a run
 * would have stored. Nothing is crawled, nothing is written, no version is
 * consumed — this is the engine behind the Crawled Pages table's Reaudit
 * button, which reports and does not rewrite.
 *
 * The audit switches are passed in rather than read from the site, and the
 * caller sets them from what the run actually did to this page. A site with SEO
 * checks turned on *since* the run would otherwise come back with findings the
 * stored version never looked for, and every one of them would read as new.
 *
 * No screenshot: the result is shown in a table row and thrown away on refresh,
 * and a data: URI per recheck would be the largest part of a response that
 * nothing keeps.
 */
export async function auditOnePage(url, { auditSeo = false, auditA11y = false, linksOnly = false } = {}) {
  const target = normalizeUrl(url);
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await newAuditContext(browser);
    const page = await context.newPage();
    const record = await visitPage(page, target.toString(), {
      host: target.hostname,
      captureShot: false,
      pageRules: [],
      linksOnly,
      auditA11y,
      auditSeo,
    });
    // Internal bookkeeping for the whole-site custom rules, which a single page
    // cannot decide. runTests deletes it for the same reason.
    delete record.ruleHits;
    return record;
  } finally {
    // In a `finally` because a thrown navigation must not leave a headless
    // Chromium running on the server for the rest of its uptime.
    await browser.close();
  }
}

export async function runTests(opts) {
  const {
    url,
    maxPages = 30,
    checkExternal = false,
    singlePage = false,
    emit = () => {},
    customTests = [],
    // Optional extra check categories. All default off, so a caller that knows
    // nothing about them gets exactly the run it always got.
    checkA11y = false,
    checkSeo = false,
    checkSsl = false,
    checkMobile = false,
    // How many pages of the crawl load at once. See CRAWL_TABS_DEFAULT.
    crawlTabs = CRAWL_TABS_DEFAULT,
    // Aborting stops the run: no more pages are handed out and the browser is closed.
    signal = null,
  } = opts;

  const mode = resolveMode(opts.mode, singlePage);
  // Broken-links mode crawls the whole site like a full run, but reports only
  // link problems: pages that don't load, and (when enabled) dead outbound
  // links. No functionality suite, no images, no JS errors, no custom rules.
  const linksOnly = mode === 'links';
  // SEO mode crawls like a full run but skips the shop: of the built-in suite it
  // runs only the SEO-group test (robots.txt and the sitemap it points at), and
  // no custom rules. Everything else it reports comes from the crawl itself.
  const seoOnly = mode === 'seo';
  // Page mode is one URL, audited the way a crawled page is — status, images, JS
  // errors, timings, SEO — and nothing else. No crawl, no shop tests, no custom
  // rules. It is the mode a single page with a design attached runs in.
  //
  // Not folded into `single`, which also visits one URL: that one runs a
  // detected subset of the suite, and runs stored under it must keep meaning
  // what they meant (see MODES above).
  const pageOnly = mode === 'page';
  const crawls = mode === 'full' || seoOnly || linksOnly;

  // What this run will actually examine, as opposed to what the site asked for.
  // Recorded on the results (and from there onto the run row) because a diff
  // between two versions has to know which categories each one looked at: a
  // finding absent from a run that never checked for it has not been fixed, and
  // saying so is the one mistake this report must never make. See diffIssues().
  const checks = {
    crawl: true, // every mode loads at least the entry page
    // The page's own quality findings — broken images, JS errors, slow load,
    // Web Vitals. Separate from `crawl`, which is only whether the page
    // answered, because Design Match wants the second and not the first: it
    // reports the design comparison, and a page's image and script problems are
    // not what it was asked about.
    //
    // Nothing gated these before, since every mode wanted them. `Page failed to
    // load` stays outside this on purpose — see CATEGORY_BY_PREFIX in
    // lib/issues.js: a dead page must never finish as a pass.
    pageAudit: !pageOnly,
    // False in seo mode even though one test of the suite runs there. The
    // category means "the functionality suite was examined", and eleven of the
    // twelve were not — marking it checked would let the next full run's missing
    // cart failure read as repaired. The one SEO-group test that does run still
    // reports normally; it is only ever judged against a run that checked the
    // whole suite, which is the conservative way round.
    func: !linksOnly && !seoOnly && !pageOnly,
    external: !!checkExternal,
    a11y: !!checkA11y && !linksOnly && !seoOnly && !pageOnly,
    seo: !!checkSeo && !linksOnly,
    ssl: !!checkSsl,
    // Off for everyone, and not a switch any more. The mobile pass was the most
    // expensive check per page — a second phone-sized visit to eight of them —
    // and is no longer wanted, so no mode offers it (CHECK_TOGGLES in
    // SiteCells.tsx) and no site row can turn it back on: `checkMobile` is still
    // accepted by this function and by the API so an old script does not error,
    // and is ignored here so there is one answer rather than two.
    //
    // The key stays rather than disappearing, because the categories in
    // lib/issues.js are what the version diff reasons about and a missing one
    // reads as "examined". The pass itself is untouched below; flip this to
    // `!!checkMobile && !linksOnly && !seoOnly` to bring it back, and see
    // isRetiredMobileKey in lib/issues.js, which has to go at the same time.
    mobile: false,
  };

  // User-defined text rules. Whole-site rules are evaluated during the crawl
  // (the page is already open, so it costs one extra innerText read); rules
  // pinned to a single URL are checked afterwards.
  const textRules = customTests.filter((t) => t.rule_type === 'text');
  const pageRules = textRules.filter((t) => t.rule_target === 'all_pages');
  const urlRules = textRules.filter((t) => t.rule_target === 'url');
  // ruleId -> { found: [urls], missing: [urls] }
  const ruleState = new Map(pageRules.map((r) => [r.id, { found: [], missing: [] }]));

  const start = normalizeUrl(url);
  const host = start.hostname;

  emit('log', { level: 'info', msg: `Starting scan of ${start.toString()}` });
  emit('log', {
    level: 'info',
    msg: {
      full: `Same-origin crawl, up to ${maxPages} pages.`,
      seo: `SEO mode — same-origin crawl of up to ${maxPages} pages, then robots.txt and the sitemap. No shop tests.`,
      page: 'Page mode — auditing this one URL. No crawl and no functionality tests.',
      links: `Broken-links mode — same-origin crawl of up to ${maxPages} pages, reporting link problems only.`,
      single: 'Single-page mode — testing only this URL (no crawl).',
      functionality:
        'Functionality-only mode — loading the entry page for its links, then running the full test suite (no crawl).',
    }[mode],
  });

  signal?.throwIfAborted();
  const browser = await chromium.launch({ headless: true });
  // Closing the browser fails every in-flight load at once instead of waiting out its timeout.
  const closeOnAbort = () => browser.close().catch(() => {});
  signal?.addEventListener('abort', closeOnAbort, { once: true });
  const context = await newAuditContext(browser);

  const results = {
    startUrl: start.toString(),
    mode, // read by lib/issues.js so a links run only yields link issues
    checks, // what this run examined — see the note where it is built

    pages: [],
    functionality: [],
    externalLinks: [],
    // Only filled when a run did not crawl — see step 2b. An empty list from a
    // crawling run is correct rather than missing: there, the page statuses the
    // crawl recorded are what say whether an internal link resolves.
    internalLinks: [],
    // Populated only when the matching category is switched on for the site.
    mobile: [],
    tls: null,
    // Every URL declared in sitemap.xml, absolute and de-duplicated. `null`
    // means the sitemap was never read — no sitemap, unreachable, or a run
    // that predates this field — which is not the same as a sitemap that
    // declares nothing. lib/issues.js relies on the difference: it stays silent
    // on null rather than reporting every page as orphaned.
    sitemapUrls: null,
    summary: {},
  };

  try {
    // Read before the crawl so the orphan check has something to compare the
    // crawl against. Only on a run that actually crawls: a single-page run
    // visits one URL, and every other sitemap entry would look orphaned simply
    // because nothing went looking for it.
    if (crawls) {
      results.sitemapUrls = await readSitemap(context, start, emit);
    }

    // ---- 1. Crawl same-origin pages ----
    const visited = new Set();
    // Pages already audited under the URL that redirected to them, kept out of the page count.
    const landedOn = new Set();
    const queued = new Set();
    const queue = [start.toString()];
    queued.add(canonical(start.toString()));
    // url -> pages that link to it, so a broken link can name where to fix it.
    const externalSources = new Map();

    // Full, SEO and broken-links runs crawl; see crawlPageLimit for how far.
    const pageLimit = crawlPageLimit(mode, maxPages);
    results.crawlLimit = pageLimit;
    // Shared by every tab, and claimed at the moment of use rather than checked
    // when a page starts: four tabs each seeing "one left" would otherwise take
    // four. Both caps are exact however many tabs are running.
    const shots = createBudget(80); // cap issue screenshots to keep the report a sane size
    // Accessibility auditing is the expensive part, so it is budgeted rather
    // than applied to every page of a large crawl.
    const a11yBudget = createBudget(checks.a11y ? A11Y_PAGE_BUDGET : 0);

    // The next URL to visit, or null when there is none *right now* — a page
    // still loading in another tab may yet add more. `visited` is filled as a
    // URL is handed out, so the page limit counts pages started, not finished.
    const nextUrl = () => {
      while (!signal?.aborted && queue.length && visited.size < pageLimit) {
        const current = queue.shift();
        const key = canonical(current);
        if (visited.has(key) || landedOn.has(key)) continue;
        visited.add(key);
        return current;
      }
      return null;
    };

    // One browser tab per worker, opened when that worker first gets a page.
    // Until the entry page has been read the queue holds nothing else, so the
    // entry page is always the first record — lib/crawlgraph.js falls back to
    // pages[0] as the root of the depth walk.
    //
    // Each tab past the first is its own browsing context — its own cookies,
    // its own session — not a second tab of the same visitor. A shop keeps one
    // cart and one session lock per visitor, and four of its pages asking for
    // the cart count at the same instant on one session got 400s and "Failed
    // to fetch" back: seventeen JavaScript errors on a 100-page run that no
    // real visitor could ever see. Tab 0 stays on the run's own context, which
    // is the one the functionality tests go on to use.
    const tabs = [];
    const tabContexts = [];
    // Per tab: the context its page lives in, and how many pages it has loaded
    // since it was last opened fresh. See TAB_RECYCLE_PAGES.
    const tabCtx = [];
    const tabUses = [];

    // What a visited page contributes beyond its own record: its custom-rule
    // results to the per-rule tally, and its outbound links to the external
    // check. One place, because a page recovered by the quiet re-check needs
    // exactly the same done for it.
    const foldPageFindings = (record) => {
      for (const hit of record.ruleHits || []) {
        const st = ruleState.get(hit.id);
        if (st) (hit.found ? st.found : st.missing).push(record.url);
      }
      delete record.ruleHits; // internal bookkeeping, not part of the report
      for (const ext of record.externalLinks) {
        if (!externalSources.has(ext)) externalSources.set(ext, new Set());
        externalSources.get(ext).add(record.url);
      }
    };
    await crawlPool(crawls ? clampCrawlTabs(crawlTabs) : 1, nextUrl, async (current, n) => {
      if (!tabs[n]) {
        const ctx = n === 0 ? context : await newAuditContext(browser);
        if (ctx !== context) tabContexts.push(ctx);
        tabCtx[n] = ctx;
        tabs[n] = await ctx.newPage();
        tabUses[n] = 0;
      } else if (tabUses[n] >= TAB_RECYCLE_PAGES) {
        await tabs[n].close().catch(() => {});
        tabs[n] = await tabCtx[n].newPage();
        tabUses[n] = 0;
      }
      tabUses[n]++;
      const page = tabs[n];

      const a11yClaimed = a11yBudget.take();
      const record = await visitPage(page, current, {
        host,
        captureShot: shots,
        // Every gate below reads `checks`, the same object recorded on the
        // results and on the run row. One source, so what a run is recorded as
        // having examined cannot disagree with what it examined.
        pageRules: checks.func ? pageRules : [],
        linksOnly,
        auditA11y: a11yClaimed,
        auditSeo: checks.seo,
      });
      // A page that never got as far as the audit hands its slot on, as the
      // one-tab crawl always did by only counting pages actually audited.
      if (a11yClaimed && !(record.a11y || record.a11yError)) a11yBudget.give();

      foldPageFindings(record);
      results.pages.push(record);
      if (record.finalUrl) {
        const landed = canonical(record.finalUrl);
        landedOn.add(landed);
        queued.add(landed);
      }

      const statusLabel = record.status || (record.error ? 'ERR' : '?');
      emit('page', record);
      emit('log', {
        level: record.ok ? 'ok' : 'error',
        msg: `[${statusLabel}] ${record.loadMs}ms  ${current}${record.retried ? ' (confirmed on retry)' : ''}`,
      });
      if (record.a11y && record.a11y.length) {
        emit('log', { level: 'warn', msg: `  ${record.a11y.length} accessibility issue(s) on ${current}` });
      }
      if (record.seo && record.seo.length) {
        emit('log', { level: 'warn', msg: `  ${record.seo.length} SEO issue(s) on ${current}` });
      }

      // Enqueue newly-found internal HTML links (only a crawling run goes on).
      if (crawls) {
        for (const link of record.internalLinks) {
          const ck = canonical(link);
          if (!queued.has(ck) && !ASSET_EXT_RE.test(link)) {
            queued.add(ck);
            queue.push(link);
          }
        }
      }
    });
    signal?.throwIfAborted();
    // Only when more than one tab actually ran: a crawl that used one measured
    // every page alone already.
    if (tabs.length > 1) {
      await recheckCrowdedPages(browser, start.toString(), results.pages, {
        host,
        linksOnly,
        auditSeo: checks.seo,
        pageRules: checks.func ? pageRules : [],
        shots,
        emit,
        // A page that failed while crowded and loads alone has findings the
        // crawl never saw. Folded in exactly as a crawled page's are. Its
        // links are not crawled — the crawl is over — but most pages a site
        // links to are reached from its navigation long before this.
        onRecovered: foldPageFindings,
      });
    }
    await Promise.all(tabs.map((p) => p.close().catch(() => {})));
    await Promise.all(tabContexts.map((c) => c.close().catch(() => {})));

    // The queue only ever holds pages not yet handed out, and the pool stops
    // with it non-empty only when the limit is what stopped it.
    results.crawlCapped = crawls && queue.length > 0;
    if (results.crawlCapped) {
      emit('log', {
        level: 'warn',
        msg: `Stopped at Max pages (${pageLimit}) with ${queue.length} more found but not visited.`,
      });
    }

    emit('log', {
      level: 'info',
      msg: linksOnly
        ? `Crawled ${results.pages.length} page(s), checking links...`
        : pageOnly
          ? `Audited ${results.pages.length} page(s). No functionality tests in this mode.`
          : `Crawled ${results.pages.length} page(s). Running functionality tests...`,
    });

    // ---- 2. Optional external link check ----
    // Pure HTTP with no page being measured, so this is the one part of a run
    // that parallelises safely — which is also why the cap can be this high.
    if (checks.external && externalSources.size) {
      const links = [...externalSources.keys()].slice(0, MAX_EXTERNAL_LINKS);
      const dropped = externalSources.size - links.length;
      emit('log', {
        level: 'info',
        msg: `Checking ${links.length} external link(s)${dropped > 0 ? ` (${dropped} beyond the ${MAX_EXTERNAL_LINKS} cap were not checked)` : ''}...`,
      });
      results.externalLinks = await checkLinksConcurrently(
        links,
        async (link) => ({
          ...(await checkLink(context, link)),
          // Naming the referring pages is what turns "this link is dead" into
          // something you can actually go and fix.
          foundOn: [...externalSources.get(link)].slice(0, 10),
        }),
        {
          onResult: (r) => {
            if (!r.ok) emit('log', { level: 'warn', msg: `External ${r.status || 'ERR'}: ${r.url}` });
          },
        }
      );
    }

    // ---- 2b. Internal links, when there was no crawl ----
    //
    // A crawling run learns whether an internal link is broken by fetching its
    // target, and lib/issues.js reads those statuses back. With one page there
    // is nothing to read: every internal link is *unknown*, which that file
    // deliberately does not report as broken. In a mode whose whole job is one
    // page, that would leave "broken links" half true.
    //
    // So the outbound check's own machinery is pointed inward as well. Recorded
    // as `internalLinks` beside `externalLinks`, and atomicIssues() folds these
    // statuses into the same page-status map a crawl fills — so the finding
    // reads identically whichever way the status was learned.
    //
    // Only when there was no crawl. A crawling run already knows, and asking
    // again over HTTP would be a second request per page for an answer it has.
    if (checks.external && !crawls) {
      const seen = new Set();
      for (const p of results.pages) {
        for (const l of p.internalLinks || []) {
          if (!ASSET_EXT_RE.test(l)) seen.add(l);
        }
      }
      // Same cap as the outbound side: one page's links, not a site's.
      const links = [...seen].slice(0, MAX_EXTERNAL_LINKS);
      if (links.length) {
        emit('log', { level: 'info', msg: `Checking ${links.length} internal link(s) on this page...` });
        results.internalLinks = await checkLinksConcurrently(
          links,
          async (link) => await checkLink(context, link),
          {
            onResult: (r) => {
              if (!r.ok) emit('log', { level: 'warn', msg: `Internal ${r.status || 'ERR'}: ${r.url}` });
            },
          }
        );
      }
    }

    // ---- 3. E-commerce functionality tests ----
    // Single-page mode auto-detects what the given URL is (product, listing,
    // contact, login or plain content page) and runs only the relevant checks
    // plus the universal cookie-banner / navigation ones. Full and
    // functionality-only modes both run the complete site-wide suite.
    let funcTests;
    if (mode === 'single') {
      // The one mode whose selection cannot be decided from the mode alone: it
      // detects what the page is first, which needs the browser.
      const built = await buildSinglePageTests(context, { start, host, results });
      funcTests = built.tests;
      emit('log', {
        level: 'info',
        msg: built.detected.length
          ? `Detected on this page: ${built.detected.join(', ')}. Running relevant checks...`
          : 'No product/contact/login features detected — running structural checks only.',
      });
    } else {
      funcTests = builtinTestsForMode(mode).map((t) => t.fn);
      const note = {
        seo: 'SEO mode — running the robots.txt / sitemap check only, no shop tests.',
        page: 'Page mode — auditing the page only, none of the shop tests.',
        links:
          checkExternal
            ? null
            : 'Internal links only — tick "External links" on the site to check outbound links too.',
      }[mode];
      if (note) emit('log', { level: 'info', msg: note });
    }

    // Every functionality result — built-in or custom — is recorded and streamed
    // the same way, so the UI can't end up showing one kind but not the other.
    const recordFunc = (res) => {
      results.functionality.push(res);
      emit('func', res);
      emit('log', {
        level: FUNC_LOG_LEVEL[res.status] || 'error',
        msg: `${res.status.toUpperCase()} — ${res.name}: ${res.detail}`,
      });
    };

    for (const t of funcTests) {
      let res;
      try {
        res = await t(context, { start, host, results });
      } catch (err) {
        // A crash is the one failure with no evidence of its own, so the stack
        // stands in for it — otherwise this row is the only one in the report
        // you cannot open up and look at.
        res = {
          name: BUILTIN_TEST_NAMES.get(t) || t.name || 'Functionality test',
          status: 'fail',
          detail: `Test crashed: ${err.message}`,
          evidence: {
            fix: 'The test itself threw before it could reach a verdict — this is a fault in the tester, not necessarily in the site.',
            steps: [{ n: 1, action: 'Ran the test', result: err.message, ok: false }],
            html: [{ label: 'Stack trace', path: '', code: String(err.stack || err.message).slice(0, 1200) }],
          },
        };
      }
      recordFunc(res);
    }

    // ---- 3b. Your own automated test cases ----
    // Skipped in broken-links, SEO and page mode: a custom text rule is a
    // functionality check — it lands in results.functionality and becomes a
    // "Functionality failure" like any built-in — and none of them runs the
    // suite. `checks.func` is the same flag that says so on the run row.
    if (textRules.length && checks.func) {
      emit('log', { level: 'info', msg: `Running ${textRules.length} custom test case(s)...` });
      pageRules.forEach((rule) => recordFunc(evaluatePageRule(rule, ruleState.get(rule.id))));
      for (const res of await runUrlRules(context, urlRules, start)) recordFunc(res);
    }

    // ---- 3c. Certificate ----
    // Cheap and independent of the crawl, so it runs even in links-only mode:
    // an expiring certificate is the most consequential thing on this list.
    if (checks.ssl) {
      results.tls = await checkCertificate(start.toString());
      emit('log', {
        level: results.tls.ok ? 'ok' : 'error',
        msg: `Certificate: ${results.tls.detail}`,
      });
    }

    // ---- 3d. Mobile pass ----
    // A second, phone-sized visit to a handful of pages. Separate from the
    // desktop crawl because the point is layout, not coverage — and because
    // desktop load timings must not be mixed with mobile ones.
    if (checks.mobile && results.pages.length) {
      // One page per template before a second of anything — see mobileTargets.
      const targets = mobileTargets(results.pages);
      if (targets.length) {
        emit('log', { level: 'info', msg: `Checking ${targets.length} page(s) at ${MOBILE_VIEWPORT.width}px mobile width...` });
        results.mobile = await runMobilePass(browser, targets, emit);
      }
    }

    signal?.throwIfAborted();

    // ---- 4. Summary ----
    results.summary = buildSummary(results);
    emit('summary', results.summary);
    emit('done', results);
    return results;
  } catch (err) {
    signal?.throwIfAborted();
    throw err;
  } finally {
    signal?.removeEventListener('abort', closeOnAbort);
    await context.close().catch(() => {});
    await browser.close().catch(() => {});
  }
}

// How many pages a run of this mode visits: the site's Max pages for every mode
// that crawls — Full Crawl, SEO Testing and Broken links.
//
// Full Crawl and SEO Testing spent a while crawling the whole site instead, up
// to a 50,000-page safety limit, with Max pages hidden for them (9fb4a5c). It was
// asked for back: a client site is often checked a few dozen pages at a time,
// and a whole-site crawl of a shop holds the one-at-a-time run queue for hours.
// The stored value was kept on every site throughout, so those sites return to
// the number they were saved with.
//
// The modes that do not crawl visit their one URL, which in functionality mode
// is what gives the tests their internal links to work from (cart, contact and
// listing pages).
export const crawlsWithMaxPages = (mode) => mode === 'full' || mode === 'seo' || mode === 'links';
export function crawlPageLimit(mode, maxPages) {
  if (crawlsWithMaxPages(mode)) return maxPages;
  return 1;
}

// How many crawl pages load at once. One tab spent most of a run waiting on
// a single server round trip; four cut a 100-page run to a fraction of that
// while staying well short of a load any site should notice — the outbound link
// check already runs at eight. A site can lower it to 1 if its server struggles.
export const CRAWL_TABS_DEFAULT = 4;
export const CRAWL_TABS_MAX = 8;

// Each crawl tab is closed and opened fresh, in the same context, after this
// many pages. A tab used to keep one page for the whole crawl, and Chromium
// keeps a page's renderer at the high-water mark of everything it has loaded:
// measured on a local shop-like fixture (40 product images and a heavy script
// per page), one tab's Chromium sat at a 1.9GB peak over 200 pages left alone,
// 574MB recycled every 20 and 228MB every 10 — times four tabs, on a host that
// bills RAM by the minute. Nothing a page is measured by changes: cookies, the
// HTTP cache and the vitals init script all live on the context, which is
// kept, and a goto on a just-opened page measured the same as on a reused one
// (median 7ms against 8ms on the fixture). Opening a page costs tens of
// milliseconds once every this-many loads.
export const TAB_RECYCLE_PAGES = 15;

// Anything that is not a whole number in range falls back to the default
// rather than to 1: a bad value should not quietly make a run four times slower.
export function clampCrawlTabs(n) {
  const v = Number(n);
  if (!Number.isInteger(v) || v < 1) return CRAWL_TABS_DEFAULT;
  return Math.min(v, CRAWL_TABS_MAX);
}

// A counter several tabs draw from. JavaScript runs one callback at a time, so
// a take() is check-and-decrement in one step and no two tabs can both get the
// last one.
export function createBudget(n) {
  let left = n;
  return {
    take() {
      if (left <= 0) return false;
      left--;
      return true;
    },
    give() {
      left++;
    },
    get left() {
      return left;
    },
  };
}

// Run `work` on everything `next` hands out, `tabs` at a time.
//
// A pool rather than batches: a tab that finishes takes the next URL at once
// instead of waiting for the slowest page of its batch. `next` returning null
// does not end the crawl while any page is still loading, because that page's
// links may be what fills the queue — an idle tab waits for one to finish and
// asks again. The crawl ends when the queue is empty and nothing is in flight.
//
// A thrown error stops new work but lets the pages already loading finish, so
// nothing is still driving the browser when runTests closes it.
export async function crawlPool(tabs, next, work) {
  let active = 0;
  let failure = null;
  const sleepers = [];
  const wakeAll = () => sleepers.splice(0).forEach((wake) => wake());

  const worker = async (n) => {
    while (!failure) {
      const item = next();
      if (item === null) {
        if (active === 0) break;
        await new Promise((wake) => sleepers.push(wake));
        continue;
      }
      active++;
      try {
        await work(item, n);
      } catch (err) {
        failure = failure || err;
      } finally {
        active--;
        wakeAll();
      }
    }
    wakeAll();
  };

  await Promise.all(Array.from({ length: Math.max(1, tabs) }, (_, n) => worker(n)));
  if (failure) throw failure;
}

// Visit a single page through loadPage, retrying it once if it failed.
async function visitPage(page, url, opts) {
  const record = await loadPage(page, url, opts);

  // A page that failed gets one more attempt before it is believed. Transient
  // DNS hiccups and momentary 502s were otherwise recorded as regressions, and
  // once alerts are switched on that noise is what makes people ignore them.
  if (!record.ok && isWorthRetrying(record)) {
    await page.waitForTimeout(RETRY_DELAY_MS);
    const second = await loadPage(page, url, opts);
    // Only the attempt returned is kept, so a screenshot the other one took
    // goes back to the shared cap instead of using up a slot for nothing.
    if ((second.ok ? record : second).screenshot) returnShot(opts.captureShot);
    if (second.ok) {
      // It works — report the successful attempt, but say it took two, because
      // a page that needs a retry is still worth knowing about.
      second.retried = true;
      second.firstAttempt = { status: record.status, error: record.error };
      return second;
    }
    record.retried = true;
    record.confirmedFailure = true;
  }
  return record;
}

// What earns a page an evidence screenshot. Shared with the quiet re-check
// below, which takes the shot away again from a page that was only "slow".
function pageHasIssue(record) {
  return (
    !record.ok ||
    !!record.error ||
    record.brokenImages.length > 0 ||
    record.jsErrors.length > 0 ||
    record.loadMs > SLOW_PAGE_MS
  );
}

// A page whose timing may have been inflated by sharing the connection with
// the other crawl tabs — any reading over a line the report acts on. Below all
// three lines a crowded reading raises nothing, so it is not worth a reload.
//
// Only pages that loaded: a page that failed has no timing to correct — see
// crowdedFailureSuspect for those.
export function crowdedTimingSuspect(record) {
  if (!record || !record.ok || record.error) return false;
  const ttfb = record.perf && record.perf.timing ? record.perf.timing.ttfb : 0;
  return (
    record.loadMs > SLOW_PAGE_MS ||
    (record.vitals && record.vitals.lcpRating === 'poor') ||
    ttfb > SLOW_TTFB_MS
  );
}

// A page that failed in a way company could have caused: a timeout, a reset, a
// 503 from a server busy with the other tabs. visitPage gave it a second try,
// but that try was crowded too, so a "Page failed to load" — the most serious
// finding a report carries — is not believed until the page fails alone.
//
// The same test visitPage uses to decide a retry is worth it. A 404 is a real
// answer however many tabs asked, and is never sent back.
export function crowdedFailureSuspect(record) {
  return !!record && !record.ok && isWorthRetrying(record);
}

// Several tabs loading at once share one connection, so every page measures
// slower than it is — on a 100-page run, four tabs turned 10 slow pages into
// 42. Each of those findings would have been a page somebody went and looked at
// for nothing, in a report a client reads.
//
// So a crowded reading is not believed until it is repeated alone: every page
// that crossed a line is loaded again, one at a time, with nothing else in
// flight, and that measurement replaces the crowded one. A page slow only
// because it had company comes back fast; a page that is really slow is still
// slow, now with an honest number. What the page *contains* — links, images,
// errors, SEO findings — is kept from the first visit; only timing is replaced,
// because timing is the only thing the company changed.
//
// The crowded reading is kept on the record as `crowdedTiming`, so a page that
// moved can still show why.
//
// Not in the crawl's own context: that one has already downloaded every image
// on these pages, and a reload served from cache would come back faster than
// the page really is — the same mistake in the other direction. A fresh
// context warmed by the entry page alone is what the one-tab crawl had when it
// met each page: the site-wide CSS, scripts and fonts cached, the page's own
// images not.
//
// The entry page is never re-checked. It was measured alone already — the
// other tabs have nothing to load until its links are read — and re-checking it
// would load it into the cache that the warm-up just filled with it, making a
// genuinely slow homepage come back fast and its finding disappear.
//
// A page that *failed* crowded is re-checked too (crowdedFailureSuspect). If it
// loads alone, the whole record is replaced: the failed visit read nothing from
// the page, so there is nothing of it worth keeping beside the new one, and
// `onRecovered` folds the new findings in the way the crawl would have.
async function recheckCrowdedPages(browser, startUrl, pages, opts) {
  const { emit } = opts;
  const notEntry = pages.filter((p) => p.url !== startUrl);
  const failed = notEntry.filter(crowdedFailureSuspect);
  const slow = notEntry.filter(crowdedTimingSuspect);
  if (!failed.length && !slow.length) return;
  const parts = [
    slow.length ? `${slow.length} that measured slow` : '',
    failed.length ? `${failed.length} that failed` : '',
  ].filter(Boolean);
  emit('log', {
    level: 'info',
    msg: `Re-checking ${parts.join(' and ')} while other pages were loading — one at a time, so each result is the page's own...`,
  });
  const context = await newAuditContext(browser);
  try {
    const page = await context.newPage();
    await page
      .goto(startUrl, { waitUntil: 'load' })
      .catch(() => {}); // warming only; a failure here just means a colder cache
    let recovered = 0;
    for (const record of failed) if (await recheckFailed(page, record, opts)) recovered++;
    let cleared = 0;
    for (const record of slow) if (await recheckTiming(page, record, opts)) cleared++;
    const done = [
      slow.length ? `${cleared} of ${slow.length} were only slow while sharing the connection` : '',
      failed.length ? `${recovered} of ${failed.length} failed page(s) loaded fine alone` : '',
    ].filter(Boolean);
    emit('log', { level: 'info', msg: `Re-check done: ${done.join('; ')}.` });
  } finally {
    await context.close().catch(() => {});
  }
}

// The re-check's own visit. No screenshot (refreshShot decides that once the
// record is settled), no accessibility audit (the crawl's budget is spent),
// and the same SEO settle as the first visit so LCP is read at the same point.
function quietVisit(page, url, { host, linksOnly, auditSeo, pageRules = [] }) {
  return loadPage(page, url, { host, captureShot: false, pageRules, linksOnly, auditA11y: false, auditSeo });
}

// True when the page's slow reading did not survive being repeated alone.
async function recheckTiming(page, record, opts) {
  const quiet = await quietVisit(page, record.url, opts);
  // A page that will not load alone keeps the reading it has: a failure here
  // is new information about the site, not a correction to the timing.
  if (quiet.error || !quiet.ok) {
    // Says why, because "could not load" alone leaves no way to tell a site
    // that was struggling (a timeout, a 503) from one that started refusing us.
    const why = quiet.error ? String(quiet.error).split('\n')[0].slice(0, 120) : `HTTP ${quiet.status}`;
    opts.emit('log', { level: 'warn', msg: `  re-check could not load ${record.url} (${why}) — keeping its first reading` });
    return false;
  }
  const wasSlow = record.loadMs > SLOW_PAGE_MS;
  record.crowdedTiming = {
    loadMs: record.loadMs,
    ttfb: record.perf && record.perf.timing ? record.perf.timing.ttfb : null,
    lcp: record.vitals ? record.vitals.lcp : null,
  };
  record.loadMs = quiet.loadMs;
  record.perf = quiet.perf;
  record.vitals = quiet.vitals;
  // The live log showed the crowded number; this is the line that says what
  // the report will show instead.
  opts.emit('log', {
    level: record.loadMs > SLOW_PAGE_MS ? 'warn' : 'ok',
    msg: `  re-check ${record.crowdedTiming.loadMs}ms → ${record.loadMs}ms  ${record.url}`,
  });
  await refreshShot(page, record, opts);
  return wasSlow && record.loadMs <= SLOW_PAGE_MS;
}

// True when a page that failed crowded loaded alone.
async function recheckFailed(page, record, opts) {
  const quiet = await quietVisit(page, record.url, opts);
  const was = record.status || 'ERR';
  if (quiet.error || !quiet.ok) {
    // Failed alone as well: the failure is real, and the record already says so.
    opts.emit('log', { level: 'error', msg: `  re-check [${was}] → [${quiet.status || 'ERR'}]  ${record.url} — fails alone too` });
    return false;
  }
  const crowdedFailure = { status: record.status, error: record.error };
  // The old screenshot shows the failure, which is no longer the finding.
  if (record.screenshot) returnShot(opts.shots);
  for (const key of Object.keys(record)) delete record[key];
  Object.assign(record, quiet, { retried: true, crowdedFailure });
  opts.onRecovered(record);
  opts.emit('log', { level: 'ok', msg: `  re-check [${was}] → [${record.status}] ${record.loadMs}ms  ${record.url} — loads fine alone` });
  await refreshShot(page, record, opts);
  return true;
}

// Bring a re-checked record's screenshot into line with what it now reports.
// A page that was only "slow" loses its shot and the slot goes back to the cap;
// a page that has an issue now and no shot — newly slow alone, or recovered
// with a broken image — gets one, taken of the page as it loaded alone.
async function refreshShot(page, record, { shots, linksOnly }) {
  const due = pageHasIssue(record) && !linksOnly;
  if (record.screenshot && !due) {
    record.screenshot = null;
    returnShot(shots);
  } else if (!record.screenshot && due && claimShot(shots)) {
    record.screenshot = await takeShot(page);
    if (!record.screenshot) returnShot(shots);
  }
}

// A viewport JPEG of the page as it stands, or null. Best-effort: evidence is
// worth having, never worth failing a page over.
async function takeShot(page) {
  try {
    await hideOverlaysForShot(page);
    const buf = await page.screenshot({ type: 'jpeg', quality: 60 });
    return 'data:image/jpeg;base64,' + buf.toString('base64');
  } catch {
    return null;
  }
}

// `captureShot` is either a plain yes/no (a single-page recheck) or the
// crawl's shared budget, which is only drawn on when a shot is actually taken.
function claimShot(captureShot) {
  return typeof captureShot === 'object' && captureShot ? captureShot.take() : !!captureShot;
}
function returnShot(captureShot) {
  if (typeof captureShot === 'object' && captureShot) captureShot.give();
}

// How long to wait before a second attempt. Long enough to outlast a blip,
// short enough not to stall a large crawl.
const RETRY_DELAY_MS = 2500;

// Settling budget before the accessibility and SEO audits read the DOM.
// Capped, because a page with analytics polling never reaches networkidle at
// all and must not hold the crawl open waiting for it.
const AUDIT_SETTLE_TIMEOUT_MS = 6000;
const AUDIT_SETTLE_FLOOR_MS = 900;
// No floor on this one: a page that never goes quiet has already waited the
// full two seconds past `load`, which is longer than the floor would add.
const SEO_SETTLE_TIMEOUT_MS = 2000;

// A 404 is a real answer and needs no second opinion; a timeout, a reset or a
// 5xx might be. Retrying every 404 on a big crawl would double its length for
// nothing.
function isWorthRetrying(record) {
  if (record.error) return true; // navigation threw: timeout, DNS, reset
  const status = record.status ?? 0;
  return status === 0 || status === 408 || status === 429 || status >= 500;
}

// Messages the browser logs at error level that describe *its own privacy
// policy*, not a fault in the page. Every crawl runs in a brand-new context
// with an empty cookie jar (see chromium.launch/newContext above), which is
// exactly the state that makes these fire — so a healthy site reports them on
// every page of every run, and they never reproduce in a browser the owner
// actually uses.
//
// The clearest case is reCAPTCHA: its iframe calls requestStorageAccess() to
// reach its own Google cookies, gets refused because there are none to grant,
// logs the refusal, and carries on working. Google chose error level for it;
// that is the only reason it ever counted as a JavaScript error here.
//
// Keep this list narrow. It is for messages that are *always* environmental —
// anything that could indicate a real defect belongs in the report. Add a
// pattern only with the reason it cannot be the site's fault.
const BROWSER_POLICY_NOISE = [
  // Storage Access API refusal — third-party embed asking for its own cookies.
  /requestStorageAccess/i,
  // Chrome's third-party cookie phase-out notices, logged by the embed that
  // tried to set one. A cold profile blocks these by definition.
  /third-party cookie will be blocked/i,
  /blocked (?:the setting of |access to storage )?.*because it came from a cross-site/i,
];

// Exported for the tests: the point of this filter is that it screens out the
// environmental messages and nothing else, and that is worth pinning down.
export function isBrowserPolicyNoise(text) {
  return BROWSER_POLICY_NOISE.some((re) => re.test(String(text)));
}

// Analytics and ad beacons that render as 0×0 "images". Not content, so never
// reported broken — and never waited for, since some of them are slow on
// purpose. Kept here rather than inside the page script so both the request
// filter below and the in-page broken-image check read the same list.
const TRACKING_PIXEL_HOSTS = /(^|\.)(bat\.bing\.com|google-analytics\.com|googletagmanager\.com|doubleclick\.net|facebook\.(com|net)|connect\.facebook\.net|scorecardresearch\.com|hotjar\.com|clarity\.ms|pinterest\.com|ct\.pinterest\.com|snapchat\.com|tiktok\.com|analytics\.tiktok\.com|criteo\.(com|net)|quantserve\.com|adroll\.com|taboola\.com|outbrain\.com|ads\.linkedin\.com|px\.ads\.linkedin\.com)$/i;

function isTrackingPixelUrl(url) {
  try {
    return TRACKING_PIXEL_HOSTS.test(new URL(url).hostname);
  } catch {
    return false;
  }
}

// The longest a page waits for images still downloading before they are
// judged. Long enough for a slow image server to answer; short enough that an
// image that never answers costs a page three seconds, not a timeout.
const IMAGE_SETTLE_MS = 3000;

// Wait for the images the browser has actually asked for to finish.
//
// The broken-image check reads `img.complete` right after `load`, and `load`
// does not wait for lazy images. A lazy image whose server answers late is
// still downloading at that moment — not complete, so not judged — and a
// broken one went unreported. Seen on a homepage whose banner image is a
// guaranteed 404: found on every quick load, missed on a 7.8-second one. Four
// tabs loading at once make late answers commoner, but the gap was there with
// one.
//
// Only requests in flight are waited on. A lazy image far down the page that
// the browser never requests is not pending, so an ordinary page waits for
// nothing. The short pause after is for the page to turn the finished
// response into the image's error state before it is read.
async function settleImages(page, pending, capMs = IMAGE_SETTLE_MS) {
  if (!pending.size) return;
  const deadline = Date.now() + capMs;
  while (pending.size && Date.now() < deadline) await page.waitForTimeout(100);
  await page.waitForTimeout(100);
}

// Visit a single page, record status, timing, images and JS errors.
// `linksOnly` keeps it to what a link check needs: status, timing and the links
// themselves. Images, JS errors and screenshots are skipped, so the run is both
// faster and free of findings the chosen mode did not ask for.
async function loadPage(page, url, { host, captureShot = false, pageRules = [], linksOnly = false, auditA11y = false, auditSeo: wantSeo = false }) {
  const jsErrors = [];
  // Counted rather than dropped quietly, so a page that looks clean can still
  // show *why* it looks clean.
  let policyNoise = 0;
  // An uncaught exception is always the page's own, so it is never screened.
  const onPageError = (e) => jsErrors.push(String(e.message || e));
  // The page's own document: its HTTP status is already the page's status, not a resource error.
  const documentUrls = new Set();
  const onNavigation = (req) => {
    if (req.isNavigationRequest() && req.frame() === page.mainFrame()) documentUrls.add(req.url());
  };
  const onConsole = (msg) => {
    if (msg.type() !== 'error') return;
    const text = msg.text();
    if (text.startsWith('Failed to load resource') && documentUrls.has(msg.location().url)) return;
    if (isBrowserPolicyNoise(text)) {
      policyNoise++;
      return;
    }
    jsErrors.push(text);
  };
  page.on('pageerror', onPageError);
  page.on('request', onNavigation);
  page.on('console', onConsole);
  // Images the browser is still downloading — see settleImages.
  const pendingImages = new Set();
  const onRequest = (req) => {
    if (req.resourceType() === 'image' && !isTrackingPixelUrl(req.url())) pendingImages.add(req);
  };
  const onRequestDone = (req) => pendingImages.delete(req);
  if (!linksOnly) {
    page.on('request', onRequest);
    page.on('requestfinished', onRequestDone);
    page.on('requestfailed', onRequestDone);
  }

  const record = {
    url,
    status: null,
    ok: false,
    loadMs: 0,
    title: '',
    error: null,
    jsErrors: [],
    // Browser privacy-policy messages screened out of jsErrors — see
    // BROWSER_POLICY_NOISE. Kept as a count for transparency, not reported.
    policyNoise: 0,
    brokenImages: [],
    internalLinks: [],
    externalLinks: [],
    nofollowInternal: [],
    // Every hop taken to reach this page, oldest first. Empty when the URL
    // answered directly. Used for the temporary-redirect and redirect-chain
    // checks, which cannot be seen from the final response alone.
    redirectChain: [],
    // Where the redirects ended, so a login wall can be told from a misconfigured redirect.
    finalUrl: null,
    imageCount: 0,
    linkCount: 0,
    perf: null,
    vitals: null, // LCP / CLS / INP, when the browser reported them
    a11y: null, // serious+critical axe violations, when auditing is on
    a11yCounts: null, // every impact level, including the ones not raised
    seo: null, // meta/heading/alt findings, when auditing is on
    screenshot: null, // data: URI, captured only when the page has an issue
  };

  const t0 = Date.now();
  try {
    const resp = await page.goto(url, { waitUntil: 'domcontentloaded' });
    // Give late/async assets a moment.
    await page.waitForLoadState('load', { timeout: 15000 }).catch(() => {});
    record.loadMs = Date.now() - t0;
    record.status = resp ? resp.status() : null;
    record.ok = resp ? resp.ok() : false;
    // Walk back up the redirects that led here. The final response carries only
    // the status of the page that answered, so a 302 chain is invisible from it
    // — `redirectedFrom()` is the only place the hops survive.
    //
    // Capped: a redirect loop would otherwise walk until the browser's own
    // limit, and ten hops is already far past "this needs fixing".
    if (resp) {
      const chain = [];
      let hop = resp.request().redirectedFrom();
      while (hop && chain.length < 10) {
        // Async in Playwright, unlike Response.status(). Without the await, `r`
        // was a Promise, so every page reached through a redirect threw "r.status
        // is not a function" here and was reported as failing to load.
        const r = await hop.response();
        chain.unshift({ url: hop.url(), status: r ? r.status() : null });
        hop = hop.redirectedFrom();
      }
      record.redirectChain = chain;
      if (chain.length) record.finalUrl = resp.url();
    }
    record.title = (await page.title().catch(() => '')) || '';

    if (!linksOnly) await settleImages(page, pendingImages);

    const data = await page.evaluate((trackingHosts) => {
      const abs = (href) => {
        try {
          return new URL(href, document.baseURI).toString();
        } catch {
          return null;
        }
      };
      const links = [...document.querySelectorAll('a[href]')]
        .map((a) => abs(a.getAttribute('href')))
        .filter(Boolean);
      // Links carrying rel="nofollow", collected separately rather than by
      // changing the shape of `links`. That array is read by lib/report.js,
      // lib/evidence.js, lib/gsheets.js and the /pages endpoint, and turning its
      // strings into objects would break all four — and the Excel workbook goes
      // to clients.
      const nofollowLinks = [...document.querySelectorAll('a[href][rel]')]
        .filter((a) => /(^|\s)nofollow(\s|$)/i.test(a.getAttribute('rel') || ''))
        .map((a) => abs(a.getAttribute('href')))
        .filter(Boolean);
      // Analytics/ad beacons render as 0×0 "images" — they are not real
      // content images, so exclude them from the broken-image report.
      const TRACKING_HOSTS = new RegExp(trackingHosts, 'i');
      const isTrackingPixel = (img) => {
        const src = img.currentSrc || img.src || '';
        let host = '';
        try { host = new URL(src).hostname; } catch { /* ignore */ }
        if (TRACKING_HOSTS.test(host)) return true;
        if (/facebook\.com\/tr|\/pixel|\/beacon|\/collect\b/i.test(src)) return true;
        // Declared 1×1 (or 0) pixel.
        const w = img.getAttribute('width'), h = img.getAttribute('height');
        if ((w === '1' || w === '0') && (h === '1' || h === '0')) return true;
        // Hidden from layout / effectively invisible.
        const st = window.getComputedStyle(img);
        if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0') return true;
        if (img.offsetParent === null && img.clientWidth <= 1 && img.clientHeight <= 1) return true;
        return false;
      };
      // An <img> with nothing in its src is not a broken image.
      //
      // The browser resolves an empty src against the document, so `img.src`
      // hands back the *page's own URL* and the finding reads "Broken image —
      // <this very page>". Somebody checked seven pages against that and found
      // nothing wrong with any of them, which is the whole cost of reporting it:
      // no file is missing, and the address given to go and look at is the page
      // you are already on. It is nearly always a template placeholder that a
      // script fills in on demand — a swatch or a gallery popup.
      //
      // `srcset` counts as a source, so a responsive image with no `src`
      // fallback is still judged on whatever URL the browser actually chose.
      const hasOwnSource = (img) =>
        (img.getAttribute('src') || '').trim() !== '' ||
        (img.getAttribute('srcset') || '').trim() !== '';
      const imgs = [...document.querySelectorAll('img')];
      const broken = imgs
        .filter((img) => img.complete && img.naturalWidth === 0 && (img.currentSrc || img.src))
        .filter(hasOwnSource)
        .filter((img) => !isTrackingPixel(img))
        .map((img) => img.currentSrc || img.src);
      return { links, nofollowLinks, imageCount: imgs.length, broken };
    }, TRACKING_PIXEL_HOSTS.source);

    record.brokenImages = linksOnly ? [] : data.broken;
    record.imageCount = data.imageCount;
    record.linkCount = data.links.length;

    // Capture a performance breakdown so slow pages can explain *why* they're
    // slow: server response time (TTFB), DOM/load milestones, total weight, and
    // the heaviest / slowest individual resources.
    record.perf = await page
      .evaluate(() => {
        const round = (n) => Math.round(n || 0);
        const nav = performance.getEntriesByType('navigation')[0];
        const res = performance.getEntriesByType('resource') || [];
        const timing = nav
          ? {
              ttfb: round(nav.responseStart),
              domContentLoaded: round(nav.domContentLoadedEventEnd),
              load: round(nav.loadEventEnd || nav.duration),
              transferKB: Math.round((nav.transferSize || 0) / 1024),
            }
          : null;
        const mapRes = (r) => ({
          url: r.name,
          ms: round(r.duration),
          kb: Math.round((r.transferSize || 0) / 1024),
          type: r.initiatorType || '',
        });
        const slowest = res.map(mapRes).sort((a, b) => b.ms - a.ms).slice(0, 8);
        const largest = res
          .map(mapRes)
          .filter((r) => r.kb > 0)
          .sort((a, b) => b.kb - a.kb)
          .slice(0, 8);
        const totalKB = Math.round(
          res.reduce((n, r) => n + (r.transferSize || 0), 0) / 1024
        );
        return { timing, slowest, largest, requestCount: res.length, totalKB };
      })
      .catch(() => null);

    const internal = [];
    const external = [];
    for (const href of data.links) {
      if (SKIP_LINK_RE.test(href)) continue;
      let u;
      try {
        u = new URL(href);
      } catch {
        continue;
      }
      if (u.hostname === host) internal.push(href);
      else if (u.protocol === 'http:' || u.protocol === 'https:') external.push(href);
    }
    record.internalLinks = [...new Set(internal)];
    record.externalLinks = [...new Set(external)];
    // Nofollow links that point back at this same host. A nofollow on an
    // outbound link is ordinary and often correct; on your own pages it throws
    // away the ranking signal for nothing, which is the only case worth raising.
    record.nofollowInternal = [
      ...new Set(
        (data.nofollowLinks || []).filter((href) => {
          try {
            return new URL(href).hostname === host;
          } catch {
            return false;
          }
        })
      ),
    ];

    // Let the page settle before auditing its markup. Third-party widgets —
    // review badges, mega-menus, consent banners — inject their DOM *after*
    // `load`, and auditing before they arrive reports a page no visitor ever
    // sees. This was found the hard way: axe reported a clean page while a real
    // browser had six links with no accessible text, all injected late.
    //
    // `networkidle` rather than a fixed sleep, so a quiet page costs almost
    // nothing and only a genuinely busy one pays the full wait. Only done when
    // an audit is actually going to run, so an ordinary crawl is unaffected.
    if (auditA11y) {
      await page.waitForLoadState('networkidle', { timeout: AUDIT_SETTLE_TIMEOUT_MS }).catch(() => {});
      // A floor as well: some pages keep a socket or a poll open for ever and
      // never reach networkidle, and those still need their widgets to land.
      await page.waitForTimeout(AUDIT_SETTLE_FLOOR_MS);
    } else if (wantSeo) {
      // The SEO audit gets a shorter settle. The full wait above runs on every
      // page that has SEO on, and on a site whose analytics never let the
      // network go quiet that was nearly seven seconds a page — two thirds of a
      // 100-page run. The late DOM that wait exists for is mostly what axe
      // judges (link text, labels); the SEO read is title, meta, headings and
      // <img> alt, which are in the server's HTML on nearly every site.
      await page.waitForLoadState('networkidle', { timeout: SEO_SETTLE_TIMEOUT_MS }).catch(() => {});
    }

    // Core Web Vitals, collected by the observers the context installed before
    // navigation. Read once the page has settled so LCP is final.
    record.vitals = await readVitals(page);

    // SEO first: it is a single cheap DOM read, and axe below may take seconds.
    if (wantSeo) {
      const seo = await auditSeo(page);
      record.seo = seo.findings;
      record.seoMeta = seoMetaFrom(seo);
      if (seo.error) record.seoError = seo.error;
    }

    if (auditA11y) {
      const a11y = await auditAccessibility(page);
      record.a11y = a11y.violations;
      record.a11yCounts = a11y.counts;
      if (a11y.error) record.a11yError = a11y.error;
    }

    // Evaluate any whole-site text rules against this page.
    if (pageRules.length) {
      record.ruleHits = await page
        .evaluate(
          (rules) => {
            const text = document.body ? document.body.innerText || '' : '';
            const lower = text.toLowerCase();
            return rules.map((r) => ({
              id: r.id,
              found: (r.cs ? text : lower).includes(r.cs ? r.value : r.value.toLowerCase()),
            }));
          },
          pageRules.map((r) => ({
            id: r.id,
            value: String(r.rule_value || ''),
            cs: !!r.rule_case_sensitive,
          }))
        )
        .catch(() => []);
    }
  } catch (err) {
    record.loadMs = Date.now() - t0;
    record.error = err.message;
    record.ok = false;
  } finally {
    page.off('pageerror', onPageError);
    page.off('request', onNavigation);
    page.off('console', onConsole);
    page.off('request', onRequest);
    page.off('requestfinished', onRequestDone);
    page.off('requestfailed', onRequestDone);
    record.jsErrors = linksOnly ? [] : [...new Set(jsErrors)].slice(0, 20);
    record.policyNoise = linksOnly ? 0 : policyNoise;
  }

  // Capture a screenshot for evidence when this page has any issue, so the Excel
  // report can show what the page looked like. Viewport-sized JPEG keeps the
  // round-trip and file size manageable.
  // The slot is claimed only once a shot is due, and handed back if taking it
  // fails, so the cap counts screenshots in the report and nothing else.
  if (pageHasIssue(record) && !linksOnly && claimShot(captureShot)) {
    record.screenshot = await takeShot(page);
    if (!record.screenshot) returnShot(captureShot);
  }

  return record;
}

// Hide consent banners, currency pickers and pop-ups so the evidence screenshot
// shows the page rather than a modal. A shot of "Choose Your Currency" over
// "Manage Privacy Consent" tells you nothing about the broken image underneath.
//
// Deliberately *not* the dismissOverlays() the functionality tests use: that one
// clicks Accept, which sets a consent cookie and would change how every later
// page in the crawl loads and audits. This only sets display:none, and only
// after the page's measurements and audits have already been taken — so nothing
// but the JPEG is affected.
async function hideOverlaysForShot(page) {
  await page.evaluate(HIDE_OVERLAYS).catch(() => {});
  // One frame for the layout to settle after things disappear.
  await page.waitForTimeout(150);
}

/* ---------------- sitemap.xml ----------------
 *
 * Read for its contents, not merely for whether it answers — that check already
 * exists as a test (testRobotsSitemap). What the crawl needs is the list of URLs
 * the site is *asking* search engines to index, so two things can be compared
 * against reality: pages the sitemap declares but nothing links to (orphans),
 * and pages it declares that the site refuses to serve as listed.
 *
 * Regex rather than an XML parser. The only thing wanted here is the text
 * between <loc> tags, this runs against a file written by the site's own CMS,
 * and adding an XML dependency to read one element would be the larger risk.
 *
 * A sitemap index (a sitemap of sitemaps) is followed one level down, which is
 * how nearly every large site publishes. Deeper nesting is rare and is left
 * unread rather than recursed without a bound.
 */
const SITEMAP_URL_CAP = 5000;

// The sitemap robots.txt declares, read by the crawl and by the sitemap test.
const ROBOTS_SITEMAP_LINE = /Sitemap:\s*(\S+)/i;

async function readSitemap(context, start, emit) {
  const robotsUrl = new URL('/robots.txt', start).toString();
  let sitemapUrl = new URL('/sitemap.xml', start).toString();
  try {
    const r = await context.request.get(robotsUrl, { timeout: 10000 });
    if (r.ok()) {
      const m = (await r.text()).match(ROBOTS_SITEMAP_LINE);
      if (m) sitemapUrl = m[1].trim();
    }
  } catch {}

  const locs = async (url) => {
    try {
      const r = await context.request.get(url, { timeout: 15000 });
      if (!r.ok()) return null;
      const body = await r.text();
      // CDATA is optional but common — PrestaShop, Magento and several WordPress
      // plugins all wrap the URL. The first version of this read `[^<\s]+`,
      // which stops dead at the `<` of `<![CDATA[`, so a wrapped sitemap
      // yielded nothing and every rule built on it silently found zero.
      const found = [
        ...body.matchAll(/<loc>\s*(?:<!\[CDATA\[\s*)?([^<\s\]]+)\s*(?:\]\]>)?\s*<\/loc>/gi),
      ].map((m) => m[1]);
      return { body, found };
    } catch {
      return null;
    }
  };

  const top = await locs(sitemapUrl);
  if (!top) return null;

  // <sitemapindex> lists sitemaps; <urlset> lists pages. Both use <loc>, so the
  // wrapper is what says which one this is.
  const isIndex = /<sitemapindex[\s>]/i.test(top.body);
  let urls = top.found;
  if (isIndex) {
    urls = [];
    for (const child of top.found.slice(0, 50)) {
      const sub = await locs(child);
      if (sub) urls.push(...sub.found);
      if (urls.length >= SITEMAP_URL_CAP) break;
    }
  }

  const out = [];
  const seen = new Set();
  for (const u of urls) {
    let abs;
    try {
      abs = new URL(u, sitemapUrl).toString();
    } catch {
      continue;
    }
    if (seen.has(abs)) continue;
    seen.add(abs);
    out.push(abs);
    if (out.length >= SITEMAP_URL_CAP) break;
  }
  if (emit) {
    emit('log', {
      level: 'info',
      msg:
        `Sitemap ${sitemapUrl}: ${out.length} URL(s)` +
        (out.length >= SITEMAP_URL_CAP ? ` (capped at ${SITEMAP_URL_CAP})` : ''),
    });
  }
  return out;
}

async function checkLink(context, url) {
  try {
    const resp = await context.request.get(url, { timeout: 15000, maxRedirects: 5 });
    return { url, status: resp.status(), ok: resp.ok() };
  } catch (err) {
    return { url, status: null, ok: false, error: err.message };
  }
}

// Outbound links are checked concurrently, so this can be far higher than the
// old serial limit of 50 without making a run appreciably longer.
const MAX_EXTERNAL_LINKS = 400;

/* ---------------- Mobile pass ---------------- */

// Whether this page has anything a picture would actually show. Tap-target
// sizes are still measured for the spreadsheet but no longer raise an issue, so
// a page whose only finding is a short banner link is not worth photographing.
//
// A zoom lock is excluded for the same reason from the other direction: the page
// renders perfectly normally, so the shot shows nothing, and the tag is site-wide
// — one screenshot per crawled page, none of which say anything, is megabytes of
// payload for no evidence. Its evidence is the tag text, which the issue panel
// prints. Every other viewport fault does show: the page renders at the wrong
// width and gets scaled down.
export const mobileHasIssue = (audit) =>
  (audit.overflowPx || 0) > 0 ||
  audit.hasViewportMeta === false ||
  viewportProblems(audit.viewportContent).some((p) => p.id !== 'viewport-zoom-disabled');

// A separate browser context so phone emulation cannot leak into the desktop
// measurements, and so its own Web Vitals are collected from a clean start.
async function runMobilePass(browser, urls, emit) {
  const context = await browser.newContext({
    viewport: MOBILE_VIEWPORT,
    userAgent: MOBILE_UA,
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
    ignoreHTTPSErrors: true,
  });
  context.setDefaultNavigationTimeout(35000);
  await context.addInitScript(VITALS_INIT_SCRIPT);

  const out = [];
  try {
    const page = await context.newPage();
    for (const url of urls) {
      const started = Date.now();
      try {
        const resp = await page.goto(url, { waitUntil: 'domcontentloaded' });
        await page.waitForLoadState('load', { timeout: 15000 }).catch(() => {});
        await page.waitForTimeout(800);
        const audit = await auditMobilePage(page);
        const vitals = await readVitals(page);
        const record = { url, ok: !!(resp && resp.ok()), loadMs: Date.now() - started, ...audit, vitals };

        // The evidence for a mobile finding has to be the phone rendering. The
        // desktop crawl's shot of the same URL shows a layout the issue is not
        // about — a tap target that is 29×18px on a phone is comfortably large
        // in that picture, which reads as the run having flagged nothing.
        //
        // Taken after the audit and the vitals, so hiding overlays cannot move
        // a measurement, and at `scale: 'css'` — this context runs at
        // deviceScaleFactor 3, and without it every shot is a 1170px-wide JPEG
        // of a 390px-wide page.
        if (mobileHasIssue(audit)) {
          try {
            await hideOverlaysForShot(page);
            const buf = await page.screenshot({ type: 'jpeg', quality: 60, scale: 'css' });
            record.screenshot = 'data:image/jpeg;base64,' + buf.toString('base64');
          } catch {
            /* screenshot is best-effort */
          }
        }
        out.push(record);
        if (audit.overflowPx > 0) {
          emit('log', {
            level: 'warn',
            msg: `  Mobile: ${url} scrolls sideways by ${audit.overflowPx}px${audit.widest ? ` (widest: ${audit.widest.selector})` : ''}`,
          });
        }
      } catch (err) {
        out.push({ url, ok: false, loadMs: Date.now() - started, error: err.message });
      }
    }
  } finally {
    await context.close().catch(() => {});
  }
  return out;
}

/* ---------------- Custom (user-defined) test cases ---------------- */

// A Trace that reports itself as one of your own test cases rather than a
// built-in — same evidence, same accordion, marked as yours.
const customTrace = (rule) => new Trace(rule.title, { custom: true, testCaseId: rule.id });

const list = (urls, n = 5) =>
  urls.slice(0, n).join(', ') + (urls.length > n ? ` …and ${urls.length - n} more` : '');

// A rule applied to every crawled page: either the text must appear on all of
// them, or it must appear on none.
function evaluatePageRule(rule, state) {
  const { found = [], missing = [] } = state || {};
  const checked = found.length + missing.length;
  const quoted = `"${rule.rule_value}"`;
  const t = customTrace(rule);

  if (!checked) {
    t.bad('Looked for pages to check this rule against', 'the crawl visited none');
    return t.skip('No pages were crawled, so this rule could not be checked');
  }

  // The offending pages in full. `detail` names five; this names every one, so
  // the fix does not have to be done in batches of five.
  const offenders = rule.rule_mode === 'not_contains' ? found : missing;
  const verb = rule.rule_mode === 'not_contains' ? 'Found here, but should not be' : 'Missing from this page';
  for (const url of offenders) t.find({ label: verb, url });

  t.step(`Checked ${checked} crawled page(s) for ${quoted}`,
    `${found.length} contain it, ${missing.length} do not`, offenders.length === 0);

  if (rule.rule_mode === 'not_contains') {
    if (!found.length) return t.pass(`${quoted} found on none of the ${checked} page(s) checked`);
    t.fix(`Remove ${quoted} from the ${found.length} page(s) listed above.`);
    return t.fail(`${quoted} found on ${found.length} of ${checked} page(s): ${list(found)}`);
  }
  if (!missing.length) return t.pass(`${quoted} present on all ${checked} page(s)`);
  t.fix(`Add ${quoted} to the ${missing.length} page(s) listed above, or narrow the rule to a single URL if it is only meant to appear on one.`);
  return t.fail(`${quoted} missing from ${missing.length} of ${checked} page(s): ${list(missing)}`);
}

// A rule pinned to one URL. Relative paths are resolved against the site root,
// so "/contact-us" works without retyping the domain.
async function runUrlRules(context, rules, start) {
  if (!rules.length) return [];
  const out = [];
  const page = await context.newPage();
  try {
    for (const rule of rules) {
      const t = customTrace(rule);
      let target;
      try {
        target = new URL(rule.rule_url, start).toString();
      } catch {
        t.bad('Resolved the URL this rule points at', `"${rule.rule_url}" is not a usable URL`);
        t.fix('Fix the URL on the test case — a path like /contact-us or a full https:// address.');
        out.push(t.fail(`"${rule.rule_url}" is not a usable URL`));
        continue;
      }
      try {
        const resp = await page.goto(target, { waitUntil: 'domcontentloaded' });
        if (!resp || !resp.ok()) {
          t.on(target).bad(`Requested ${target}`, `HTTP ${resp ? resp.status() : 'no response'}`);
          await t.shot(page);
          t.fix('The page this rule checks does not load, so the rule itself was never tested. Fix the page or point the rule elsewhere.');
          out.push(t.fail(`${target} returned HTTP ${resp ? resp.status() : 'no response'}`));
          continue;
        }
        await page.waitForTimeout(600); // let late-rendered content settle
        const text = await page.evaluate(() => (document.body ? document.body.innerText || '' : ''));
        const hay = rule.rule_case_sensitive ? text : text.toLowerCase();
        const needle = rule.rule_case_sensitive
          ? String(rule.rule_value || '')
          : String(rule.rule_value || '').toLowerCase();
        const present = hay.includes(needle);
        const quoted = `"${rule.rule_value}"`;
        const mustBeAbsent = rule.rule_mode === 'not_contains';
        t.on(target)
          .ok(`Opened ${target}`, `HTTP ${resp.status()}, ${text.length} characters of text`)
          .step(
            `Searched the page text for ${quoted}${rule.rule_case_sensitive ? ' (case-sensitive)' : ''}`,
            present ? 'found it' : 'not present anywhere on the page',
            mustBeAbsent ? !present : present
          );

        if (mustBeAbsent ? !present : present) {
          out.push(t.pass(mustBeAbsent ? `${quoted} is correctly absent from ${target}` : `${quoted} found on ${target}`));
          continue;
        }
        // Failed. A picture of the page is what settles "is the text really
        // missing, or is the rule looking at the wrong page?".
        await t.shot(page);
        t.fix(mustBeAbsent
          ? `${quoted} still appears on this page — remove it, or drop the rule if it is no longer wanted.`
          : `${quoted} is not in this page's text. Check the exact wording and casing, and that it is real text rather than an image or alt attribute.`);
        out.push(t.fail(mustBeAbsent ? `${quoted} was found on ${target} but should not be there` : `${quoted} not found on ${target}`));
      } catch (err) {
        t.bad(`Tried to open ${target}`, err.message);
        out.push(t.fail(`Could not check ${target}: ${err.message}`));
      }
    }
  } finally {
    await page.close().catch(() => {});
  }
  return out;
}

/* ---------------- Functionality tests ---------------- */

// Single-page mode: inspect the given URL once, work out what kind of page it is,
// and return the list of relevant tests to run against it. Universal checks
// (cookie banner, navigation) always run; a product/listing/contact/login check
// is added only when that feature is actually present on the page.
async function buildSinglePageTests(context, shared) {
  const { start } = shared;
  const page = await context.newPage();
  let sig = null;
  try {
    await page.goto(start.toString(), { waitUntil: 'domcontentloaded' }).catch(() => null);
    await page.waitForTimeout(700);
    sig = await page
      .evaluate((cardSels) => {
        const qAny = (sels) =>
          sels.some((s) => {
            try {
              return !!document.querySelector(s);
            } catch {
              return false;
            }
          });
        const clickable = [
          ...document.querySelectorAll('button, a, input[type=submit], input[type=button]'),
        ];
        // A subset of ADD_TO_CART_SELECTORS: only the plain-CSS ones, since
        // Playwright's :has-text() is meaningless to querySelector. The text
        // match below covers what those would have caught.
        const hasAtc =
          qAny([
            'button#add-to-cart-or-refresh',
            '[data-button-action=add-to-cart]',
            'button.add-to-cart',
            '.add-to-cart',
            '#add_to_cart',
            'button.add_to_cart',
          ]) ||
          clickable.some((b) => /add to (cart|basket)/i.test(b.textContent || b.value || ''));
        let cardCount = 0;
        for (const s of cardSels) {
          try {
            const n = document.querySelectorAll(s).length;
            if (n) {
              cardCount = n;
              break;
            }
          } catch {
            /* invalid selector — skip */
          }
        }
        const hasFilters = qAny([
          '#search_filters',
          '.faceted-search',
          '.facet',
          '.filter',
          '#js-product-list-top',
        ]);
        const forms = [...document.querySelectorAll('form')];
        const contactForm = forms.find(
          (f) =>
            (f.querySelector('textarea') || f.querySelector('[name*=message i]')) &&
            f.querySelectorAll('input, textarea, select').length >= 2
        );
        const hasEmail = !!document.querySelector(
          'input[type=email], input[name=email], input[name*=email i]'
        );
        const hasPass = !!document.querySelector('input[type=password]');
        // Is this the order page itself? If somebody points the tester at their
        // checkout, the payment check is the whole reason they did.
        const hasCheckout =
          qAny(['#checkout', '.checkout', '#order', '#checkout-payment-step', '.payment-options', '.wc_payment_methods']) ||
          /payment method|billing address|shipping address|order summary/i.test(
            document.body ? document.body.innerText : ''
          );
        return {
          hasAtc,
          cardCount,
          hasFilters,
          hasContact: !!contactForm,
          contactFields: contactForm
            ? contactForm.querySelectorAll('input, textarea, select').length
            : 0,
          hasLogin: hasEmail && hasPass,
          hasCheckout,
        };
      }, PRODUCT_CARD_CONTAINERS)
      .catch(() => null);
  } finally {
    await page.close().catch(() => {});
  }

  const tests = [];
  const detected = [];

  // Universal — a cookie banner and header navigation appear on every page.
  tests.push(testCookieConsent, testNavigation);

  if (sig && sig.hasAtc) {
    detected.push('product page');
    cacheFor(shared.results).candidates = [start.toString()]; // point Add-to-cart at this URL
    tests.push(testProductAddToCart);
  } else if (sig && sig.cardCount >= 2) {
    detected.push('category/listing page');
    const count = sig.cardCount;
    const filters = sig.hasFilters;
    tests.push(async () => ({
      name: 'Category / listing page',
      status: 'pass',
      detail: filters
        ? `${count} products listed, filter panel present`
        : `${count} products listed (no filter panel detected)`,
    }));
  }

  if (sig && sig.hasContact) {
    detected.push('contact form');
    const n = sig.contactFields;
    tests.push(async () => ({
      name: 'Contact form',
      status: 'pass',
      detail: `Contact form present (${n} fields)`,
    }));
  }

  if (sig && sig.hasLogin) {
    detected.push('login form');
    tests.push(async () => ({
      name: 'Login / account form',
      status: 'pass',
      detail: 'Email + password fields present',
    }));
  }

  if (sig && sig.hasCheckout) {
    detected.push('checkout page');
    // Point the payment check at this URL rather than letting it hunt through
    // /order and /checkout — this page is the one that was asked about.
    cacheFor(shared.results).checkoutUrl = start.toString();
    tests.push(testPaymentGateway);
  }

  return { tests, detected };
}

async function testHomepage(context, { start }) {
  const t = new Trace('Homepage loads');
  const page = await context.newPage();
  try {
    const resp = await page.goto(start.toString(), { waitUntil: 'domcontentloaded' });
    const status = resp ? resp.status() : 0;
    const title = (await page.title().catch(() => '')) || '';
    const bodyText = (await page.evaluate(() => document.body?.innerText?.length || 0)) || 0;
    t.on(page)
      .step(`Requested ${start.toString()}`, status ? `HTTP ${status}` : 'no response', !!(resp && resp.ok()))
      .step('Read the page title', title ? `"${title}"` : 'the page has no <title>', !!title)
      .step('Measured the rendered text', `${bodyText} characters in <body>`, bodyText > 100);

    if (resp && resp.ok() && bodyText > 100) {
      return t.pass(`HTTP ${status}, title "${title.slice(0, 60)}"`);
    }
    await t.shot(page);
    t.fix(
      status && status >= 400
        ? `The entry URL returns HTTP ${status}. Check the URL saved against this site, and the server's response for it.`
        : `The page responded but rendered only ${bodyText} characters — it is most likely erroring during render or blocked behind a bot check.`
    );
    return t.fail(`HTTP ${status}, body length ${bodyText}`);
  } finally {
    await page.close().catch(() => {});
  }
}

// How a finding labels what came back: a Playwright response, a bare status
// code (0 or missing when nothing answered), or a checkLink-style result.
const respStatus = (resp) => (resp ? `HTTP ${resp.status()}` : 'ERROR');
const httpOrError = (status) => (status ? `HTTP ${status}` : 'ERROR');
const fetchOutcome = (r) => (r.ok ? `HTTP ${r.status}` : r.error || `HTTP ${r.status || 'no response'}`);

async function testNavigation(context, { start, host }) {
  const t = new Trace('Main & mega-menu links');
  const page = await context.newPage();
  const MAX_NAV_LINKS = 1000; // cover top-level nav + all mega-menu panels
  try {
    await page.goto(start.toString(), { waitUntil: 'domcontentloaded' });
    t.on(page).ok('Opened the entry page', start.toString());
    const collected = await page.evaluate(
      ({ host, cap }) => {
        // Header/nav scopes plus common mega-menu / dropdown panel containers —
        // these hold the expandable sub-menus (Type/Size, categories, etc.) that
        // are hidden until hover but still present in the DOM.
        const scopes = [
          'header',
          'nav',
          '.menu',
          '#menu',
          '.navbar',
          '[role=navigation]',
          '.mega-menu',
          '.megamenu',
          '[class*=mega-menu]',
          '[class*=megamenu]',
          '.dropdown-menu',
          '.sub-menu',
          '.submenu',
          '.nav-dropdown',
          '.menu-dropdown',
          'ul.menu-content',
        ];
        // The trail of menu labels above a link — "Sofas → Chesterfield Sofas"
        // — which is how you find it again on the site. A dead mega-menu link
        // is invisible until you hover the right panel, so the path is the
        // difference between a fixable report and a URL to go hunting for.
        const menuPath = (a) => {
          const trail = [];
          for (let n = a.parentElement; n && n !== document.body && trail.length < 4; n = n.parentElement) {
            let level = false;
            try {
              level = n.matches('li, .menu-item, [class*=submenu], [class*=sub-menu], [class*=dropdown], [class*=mega]');
            } catch {
              level = false;
            }
            if (!level) continue;
            const label = n.querySelector(':scope > a, :scope > button, :scope > h2, :scope > h3, :scope > h4, :scope > span');
            if (!label || label === a || label.contains(a)) continue;
            const text = (label.innerText || '').replace(/\s+/g, ' ').trim();
            if (text && text.length < 40 && !trail.includes(text)) trail.unshift(text);
          }
          return trail.join(' → ');
        };

        const found = new Map();
        for (const sel of scopes) {
          let nodes;
          try {
            nodes = document.querySelectorAll(`${sel} a[href]`);
          } catch {
            continue; // skip any selector this browser rejects
          }
          nodes.forEach((a) => {
            const href = a.getAttribute('href');
            try {
              const u = new URL(href, document.baseURI);
              if (u.hostname !== host || /^(mailto:|tel:|javascript:)/i.test(href)) return;
              const url = u.toString();
              if (found.has(url)) return;
              const r = a.getBoundingClientRect();
              found.set(url, {
                url,
                href,
                text: (a.innerText || a.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().slice(0, 120),
                menu: menuPath(a),
                html: (a.outerHTML || '').slice(0, 600),
                // A mega-menu link has no box until its panel is hovered. Worth
                // saying, so nobody looks for it in the header and gives up.
                hidden: r.width === 0 || r.height === 0,
              });
            } catch {}
          });
        }
        const all = [...found.values()];
        return { total: all.length, links: all.slice(0, cap) };
      },
      { host, cap: MAX_NAV_LINKS }
    );

    const navLinks = collected.links;
    if (!navLinks.length) {
      t.bad('Looked for header, nav and mega-menu links', 'none found in any known nav container');
      await t.shot(page);
      t.fix('The header may be rendered after load, or use containers this tester does not recognise — check the nav markup.');
      return t.skip('No navigation links detected');
    }
    t.ok(`Collected ${collected.total} unique same-origin link(s) from the header and mega-menu panels`,
      `checking ${navLinks.length}`);

    let okCount = 0;
    const failures = [];
    for (const link of navLinks) {
      const r = await checkLink(context, link.url);
      if (r.ok) okCount++;
      else failures.push({ ...link, status: r.status, error: r.error });
    }
    const capNote =
      collected.total > navLinks.length ? ` (of ${collected.total} found; checked first ${navLinks.length})` : '';

    if (failures.length === 0) {
      t.ok(`Followed all ${navLinks.length} link(s)`, 'every one returned an OK status');
      return t.pass(`${okCount}/${navLinks.length} nav & mega-menu links OK${capNote}`);
    }

    t.bad(`Followed all ${navLinks.length} link(s)`, `${failures.length} did not resolve`);
    for (const f of failures) {
      t.find({
        label: f.text || f.href || f.url,
        url: f.url,
        status: httpOrError(f.status),
        detail: f.error || (f.status === 404 ? 'Page does not exist' : `Server returned ${f.status}`),
        where: [f.menu, f.hidden ? 'in a hover-only mega-menu panel' : ''].filter(Boolean).join(' · '),
      });
    }
    // The markup of the links that are broken — paste-ready for whoever edits
    // the menu — and a shot of what a visitor lands on, which is the fastest
    // way to tell a genuine 404 from a redirect loop or a WAF block.
    for (const f of failures.slice(0, 3)) {
      t.snippet(`Menu link → ${f.status || 'ERR'} ${f.text || f.url}`, f.html);
    }
    const worst = failures[0];
    await page.goto(worst.url, { waitUntil: 'domcontentloaded' }).catch(() => {});
    // `shot` records where the page actually ended up, which is deliberate: a
    // link that redirects into an error page is worth seeing as such.
    await t.shot(page);
    t.fix(
      `Point the menu entry "${worst.text || worst.href}" at a page that exists, or remove it — ` +
      `it is linked from the header${worst.menu ? ` under ${worst.menu}` : ''}.`
    );

    return t.fail(
      `${failures.length} broken of ${navLinks.length}${capNote}: ` +
      failures.slice(0, 5).map((f) => `${f.status || 'ERR'} ${f.url}`).join('; ')
    );
  } finally {
    await page.close().catch(() => {});
  }
}

// Used when no product name can be read off the page to search for.
// Only reached when a site gives us nothing to work with — no product cards, no
// product links, no usable words in its own navigation or title. Searching a
// term the shop cannot possibly sell still proves the search box responds, but
// it is a much weaker check than searching for something real, so every effort
// is made to derive a word from the site first.
const SEARCH_FALLBACK_QUERY = 'shirt';

// Words that appear on every storefront and say nothing about what it sells.
const GENERIC_WORDS = new Set([
  'shop', 'home', 'sale', 'new', 'all', 'the', 'and', 'for', 'our', 'your', 'with', 'from',
  'contact', 'about', 'delivery', 'blog', 'login', 'account', 'basket', 'cart', 'checkout',
  'free', 'samples', 'sample', 'brochure', 'showroom', 'menu', 'search', 'sign', 'order',
  'view', 'more', 'shipping', 'returns', 'help', 'faq', 'terms', 'privacy', 'guarantee',
  'products', 'product', 'collection', 'collections', 'category', 'categories', 'range',
  'quick', 'best', 'top', 'offers', 'deals', 'gift', 'gifts', 'store', 'stores', 'online',
  'buy', 'now', 'today', 'made', 'handmade', 'handcrafted', 'british', 'quality', 'style',
  'styles', 'design', 'designs', 'inspiration', 'reviews', 'trustpilot', 'finance', 'credit',
  // Units and facet labels — they repeat constantly in filters ("0-6 months",
  // "2 years") and describe how a shop slices its catalogue, not what it sells.
  'year', 'years', 'month', 'months', 'week', 'weeks', 'days', 'size', 'sizes',
  'colour', 'colours', 'color', 'colors', 'price', 'prices', 'save', 'browse', 'explore',
]);

// The vocabulary a shop uses about itself: its navigation labels, main heading
// and title. The word it repeats most is almost always what it sells.
function siteVocabularyTerm(page) {
  return page
    .evaluate((generic) => {
      const stop = new Set(generic);
      const sources = [];
      for (const a of document.querySelectorAll('header a, nav a')) {
        const t = (a.innerText || '').trim();
        if (t && t.length < 40) sources.push(t);
      }
      const h1 = document.querySelector('h1');
      if (h1) sources.push(h1.innerText || '');
      sources.push(document.title || '');

      const freq = new Map();
      for (const s of sources) {
        for (const raw of s.split(/[^\p{L}]+/u)) {
          const w = raw.toLowerCase();
          if (w.length < 4 || w.length > 20 || stop.has(w)) continue;
          freq.set(w, (freq.get(w) || 0) + 1);
        }
      }
      if (!freq.size) return '';
      // Most repeated wins; ties go to the longer, more distinctive word.
      const best = [...freq.entries()].sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)[0];
      return best[1] >= 2 ? best[0] : '';
    }, [...GENERIC_WORDS])
    .catch(() => '');
}

// Pick a query the store has a real chance of matching: take the first product
// card's name and keep its first couple of words (a full product title, with SKU
// and variant, rarely matches). Falls back to a generic term.
async function deriveSearchQuery(page) {
  const term = await page
    .evaluate((sels) => {
      for (const sel of sels) {
        let el;
        try {
          el = document.querySelector(sel);
        } catch {
          continue; // invalid selector for this browser — skip
        }
        const raw = ((el && (el.getAttribute('title') || el.textContent)) || '')
          .trim()
          .replace(/\s+/g, ' ');
        if (raw.length < 3) continue;
        const cleaned = raw
          .split(' ')
          .slice(0, 2)
          .join(' ')
          .replace(/[^\p{L}\p{N} -]/gu, '')
          .trim();
        if (cleaned.length >= 3) return cleaned;
      }

      // No recognisable product card — take the name from a link that points at
      // a product and carries an image. Searching for a word the shop actually
      // sells is a far better test than the generic fallback term.
      for (const a of document.querySelectorAll('a[href]')) {
        if (!a.querySelector('img')) continue;
        if (a.hostname !== location.hostname) continue; // review widgets, socials
        const r = a.getBoundingClientRect();
        if (r.width < 60 || r.height < 60) continue;
        // Image-only cards are common — fall back to the image's alt text.
        const img = a.querySelector('img');
        const raw = (a.getAttribute('title') || a.innerText || (img && img.alt) || '')
          .trim()
          .replace(/\s+/g, ' ');
        const cleaned = raw.split(' ').slice(0, 2).join(' ').replace(/[^\p{L}\p{N} -]/gu, '').trim();
        // Must read like a name, not a rating, price or call to action.
        if (cleaned.length < 3 || /\d/.test(cleaned)) continue;
        if (/^(shop|view|more|home|read|learn|order|free|new)\b/i.test(cleaned)) continue;
        return cleaned;
      }
      return '';
    }, PRODUCT_CARD_SELECTORS)
    .catch(() => '');
  if (term) return term;

  // No product name to be had — fall back to the shop's own vocabulary before
  // resorting to a word it has never heard of.
  return (await siteVocabularyTerm(page)) || SEARCH_FALLBACK_QUERY;
}

async function testSearch(context, { start }) {
  const t = new Trace('Product search');
  const page = await context.newPage();
  try {
    // Clear the gates first — a cookie wall or currency modal swallows the click
    // on the search icon, and the test then reports "no search box detected".
    await openForTesting(page, start.toString());
    const query = await deriveSearchQuery(page);
    t.on(page)
      .ok('Opened the entry page and cleared any consent overlay', start.toString())
      .step('Picked a search term from the site\'s own content', `"${query}"`, null);
    const selectors = [
      'input[type=search]',
      'input[name*=search i]',
      'input[name=s]',
      'input[name=q]',
      'input[name=search_query]', // PrestaShop block search
      'input.form-search-control',
      'input[placeholder*=search i]',
      'input[aria-label*=search i]',
      '#search input',
      '#search_widget input',
      '.search input',
      'form[role=search] input',
      'form[action*=search i] input:not([type=hidden])',
    ];

    // Icons/buttons that reveal a hidden or fullscreen search box (e.g. the
    // "shopsearch" / fullscreen-search modules that hide the input until clicked).
    const toggleSelectors = [
      '.search-toggle',
      '.js-search-toggle',
      '.header-search-toggle',
      '[data-toggle=search]',
      '[data-target*=search i]',
      'button[aria-label*=search i]',
      'a[aria-label*=search i]',
      'button:has(.fa-search)',
      'a:has(.fa-search)',
      '.fa-search',
    ];

    const findVisible = async () => {
      const hit = await firstVisible(page, selectors);
      return hit ? hit.locator : null;
    };

    let input = await findVisible();
    if (input) t.ok('Found a visible search box');

    // Search box hidden behind a toggle icon — click it, then re-check.
    if (!input) {
      for (const sel of toggleSelectors) {
        const toggle = await firstVisible(page, [sel]);
        if (toggle) {
          await toggle.locator.click({ timeout: 3000 }).catch(() => {});
          // A client-rendered header mounts the input after the click, so give
          // it longer than a CSS reveal would need.
          await page.waitForTimeout(1000);
          input = await findVisible();
          if (input) {
            t.ok('Search box was hidden — revealed it', `clicked ${sel}`);
            break;
          }
        }
      }
    }

    // Last resort: the input exists in the DOM but stays hidden — interact forcibly.
    let forced = false;
    if (!input) {
      for (const sel of selectors) {
        const el = page.locator(sel).first();
        if (await el.count().catch(() => 0)) {
          input = el;
          forced = true;
          t.step('Search box is in the DOM but never becomes visible — typing into it forcibly', sel, null);
          break;
        }
      }
    }

    if (!input) {
      t.bad('Looked for a search box', `none of ${selectors.length} field selectors or ${toggleSelectors.length} toggle selectors matched`);
      await t.shot(page);
      t.fix('No search field found in the header. If this shop has search, its input needs a recognisable type, name or aria-label.');
      return t.skip('No search box detected');
    }
    await t.element('Search field', input);

    await input.click({ timeout: 5000, force: forced }).catch(() => {});
    await input.fill(query, { force: forced }).catch(async () => {
      await input.type(query).catch(() => {});
    });
    // Let a controlled input catch up. A React search box keeps the term in
    // component state, and submitting in the same tick sends the state as it
    // was — an empty query — even though the box visibly holds the text.
    await page.waitForTimeout(600);

    const before = page.url();
    t.ok(`Typed "${query}" and pressed Enter`);
    await Promise.allSettled([
      page.waitForLoadState('domcontentloaded', { timeout: 15000 }),
      input.press('Enter'),
    ]);
    await page.waitForTimeout(1200);

    // Enter may not submit a force-filled/hidden input — submit the form directly.
    if (page.url() === before) {
      t.step('Enter did not navigate — submitted the form element directly', '', null);
      await Promise.allSettled([
        page.waitForNavigation({ timeout: 12000 }).catch(() => {}),
        input.evaluate((el) => {
          const f = el.closest('form');
          if (f) f.submit();
        }).catch(() => {}),
      ]);
      await page.waitForTimeout(1000);
    }

    // Verify the search actually *worked* — a page that merely loaded proves
    // nothing. Either it lists products, or it says it found none; both mean the
    // search feature is functioning.
    const readResults = async () => {
      const cards = await countProducts(page);
      const info = await page.evaluate(() => {
        const text = (document.body?.innerText || '').toLowerCase();
        const noResults =
          /no results|no products|0 results|nothing found|no matches|did not match|couldn'?t find|could not find|sorry, no/i.test(
            text
          );
        return { url: location.href, bodyLen: text.length, noResults };
      });
      return { ...info, cards };
    };

    // A client-rendered results grid arrives after the navigation settles, so
    // poll for it. Checking once on a fixed delay reports "found nothing" for a
    // search that is about to render a full page of products.
    let info = await readResults();
    const deadline = Date.now() + 8000;
    while (!info.cards && Date.now() < deadline) {
      await page.waitForTimeout(600);
      info = await readResults();
    }

    t.on(info.url);
    if (info.cards > 0) {
      t.ok('Read the results page', `${info.cards} product(s) on ${info.url}`);
      return t.pass(`Search for "${query}" returned ${info.cards} product(s): ${info.url}`);
    }
    if (info.noResults) {
      t.ok('Read the results page', 'no matches, and the site said so');
      return t.pass(`Search works — "${query}" matched nothing and the site showed a no-results message`);
    }
    if (info.url === before) {
      t.bad('Waited for the results page', 'the URL never changed, so the search never submitted');
      await t.shot(page, input);
      t.fix('Submitting the search box does nothing. Check the form has an action and method, and that no JS error is stopping the submit handler.');
      return t.fail(`Search for "${query}" never submitted — the page did not change`);
    }
    if (info.bodyLen <= 100) {
      t.bad('Read the results page', `${info.url} rendered only ${info.bodyLen} characters`);
      await t.shot(page);
      t.fix(`The results URL loads but renders nothing. Check the search results template and the server log for ${info.url}.`);
      return t.fail(`Search for "${query}" submitted but the results page is empty`);
    }
    t.step('Read the results page', `${info.url} rendered ${info.bodyLen} characters, but no product grid or no-results message was recognised`, null);
    await t.shot(page);
    t.fix('The search submitted and a page came back, but the tester could not tell whether it found anything. Open the URL above and check it by eye.');
    return t.skip(
      `Search for "${query}" submitted (${info.url}) but results could not be verified — no product grid or no-results message recognised`
    );
  } finally {
    await page.close().catch(() => {});
  }
}

// Add-to-cart button selectors across common e-commerce platforms.
const ADD_TO_CART_SELECTORS = [
  'button#add-to-cart-or-refresh',
  '[data-button-action=add-to-cart]',
  'button[name=Submit]',
  'button.add-to-cart',
  'button.add_to_cart',
  '.add-to-cart',
  '#add_to_cart',
  'button:has-text("Add to cart")',
  'button:has-text("Add to basket")',
  'a:has-text("Add to cart")',
  'button:has-text("Add to Cart")',
];

// Product-card container selectors (without the inner <a>) for counting results.
export const PRODUCT_CARD_CONTAINERS = [
  '.product-miniature',
  '.js-product',
  'article.product',
  '.product-container',
  '.thumbnail-container',
  '.product-item',
  '.product-card',
  'li.product',
  '[data-product-id]',
  // CSS modules hash the class (`ProductCard_card__SYf4d`); only the outermost match is the card.
  '[class*="productcard" i]:not([class*="productcard" i] *)',
];

// How many products are on the page right now. Known card classes first; failing
// that, count distinct product links that carry an image — a client-rendered
// grid often has no recognisable class at all, and counting zero products would
// make both the search and filter tests report "inconclusive" on a working shop.
function countProducts(page) {
  return page.evaluate((cardSels) => {
    for (const sel of cardSels) {
      try {
        const n = document.querySelectorAll(sel).length;
        if (n) return n;
      } catch {
        /* invalid selector for this browser — skip */
      }
    }
    const hrefs = new Set();
    for (const a of document.querySelectorAll('a[href]')) {
      if (!a.querySelector('img')) continue;
      const href = a.getAttribute('href') || '';
      if (!href || href.startsWith('#') || /^(mailto:|tel:|javascript:)/i.test(href)) continue;
      const r = a.getBoundingClientRect();
      if (r.width < 60 || r.height < 60) continue; // logos, icons, payment badges
      hrefs.add(href.split('?')[0]);
    }
    return hrefs.size;
  }, PRODUCT_CARD_CONTAINERS);
}

// Memoized product-URL discovery — computed once per run and reused by the
// add-to-cart, checkout and payment tests (all need a real product).
async function getProductCandidates(context, shared) {
  const cache = cacheFor(shared.results);
  if (cache.candidates) return cache.candidates;
  const page = await context.newPage();
  try {
    cache.candidates = await collectProductCandidates(page, shared);
  } finally {
    await page.close().catch(() => {});
  }
  return cache.candidates;
}

// Cookie walls, currency pickers and newsletter pop-ups sit on top of the page
// and swallow every click aimed at what's underneath. Without clearing them the
// click silently times out and the test blames the button it never reached.
const OVERLAY_ACCEPT_WORDS = [
  'accept all', 'accept cookies', 'allow all', 'i agree', 'agree', 'accept',
  'got it', 'continue', 'confirm', 'save', 'ok', 'no thanks', 'dismiss', 'close',
];

async function dismissOverlays(page) {
  await page.keyboard.press('Escape').catch(() => {});
  await page.waitForTimeout(250);

  // A few rounds: dismissing a cookie wall often reveals the pop-up behind it.
  for (let round = 0; round < 3; round++) {
    const hit = await page
      .evaluate((words) => {
        const vis = (el) => {
          if (!el) return false;
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        };
        // Only things that look like an entry gate. Size alone is not enough:
        // a filter drawer or a product-option panel is also a big fixed box,
        // and closing those breaks the very feature a later test is checking.
        const gateText =
          /cookie|consent|gdpr|privacy|currency|country|region|language|newsletter|subscribe|deliver(y|ing) to/i;
        const overlays = [];
        for (const el of document.querySelectorAll('div, section, aside, dialog')) {
          const s = getComputedStyle(el);
          if (s.position !== 'fixed' || s.visibility === 'hidden' || s.display === 'none') continue;
          if (!vis(el)) continue;
          const cls = (el.className || '').toString();
          const looksLikeGate =
            gateText.test(el.innerText || '') ||
            el.getAttribute('role') === 'dialog' ||
            el.getAttribute('aria-modal') === 'true' ||
            /consent|cookie|gdpr|\bmodal\b/i.test(cls);
          if (!looksLikeGate) continue;
          const r = el.getBoundingClientRect();
          const wide = r.width >= innerWidth * 0.5;
          const tall = r.height >= innerHeight * 0.25;
          if ((wide && tall) || wide || +s.zIndex > 100000) overlays.push(el);
        }
        for (const o of overlays) {
          for (const b of o.querySelectorAll(
            'button, a[role=button], [role=button], input[type=button], input[type=submit]'
          )) {
            if (!vis(b)) continue;
            const t = (b.innerText || b.value || b.getAttribute('aria-label') || '')
              .trim().toLowerCase().replace(/\s+/g, ' ');
            if (!t || t.length > 24) continue;
            if (words.some((w) => t === w || t.startsWith(w + ' '))) {
              b.click();
              return t;
            }
          }
          const x = o.querySelector('[aria-label*="close" i], button.close, .modal-close');
          if (vis(x)) {
            x.click();
            return 'close';
          }
          // Some gates have no dismiss at all — a currency or region chooser
          // that insists on an answer. Confirm whatever it has pre-selected,
          // which is what it is asking the visitor to do.
          if (/currency|country|region|language|deliver(y|ing) to/i.test(o.innerText || '')) {
            const pick =
              o.querySelector('.active, [aria-selected=true], [aria-checked=true], .selected') ||
              o.querySelector('a, button');
            if (vis(pick)) {
              pick.click();
              return 'confirm pre-selected choice';
            }
          }
        }
        return null;
      }, OVERLAY_ACCEPT_WORDS)
      .catch(() => null);
    if (!hit) break;
    await page.waitForTimeout(600);
  }
}

// Bespoke option pickers: a row you click that opens a panel of choices, with
// no <select> or radio anywhere in the markup. Drive one the way a shopper
// does — open the first unanswered row, take the first choice offered, repeat.
//
// Real mouse clicks at coordinates rather than element clicks: these widgets
// hang their handler off the row, and a synthetic click on an inner span can
// land on a decorative child and do nothing.
async function driveOptionWidgets(page, maxRounds = 8) {
  const picked = [];
  let lastLabel = null;
  let stuck = 0;

  // Anything a panel offers that isn't a choice.
  const SKIP_LABELS = '^(back|close|x|×|cancel|done|next|previous|prev|follow us|menu|skip)$';

  for (let round = 0; round < maxRounds; round++) {
    // An unanswered row reads "3 Choose Feet Select"; once answered it reads
    // "3 Feet : Mahogany Change", so the colon rules it out. `core` drops rows
    // that are nothing but the affordance itself — the bare "Select" span
    // inside the row, which carries no click handler of its own.
    const trigger = await page
      .evaluate(() => {
        const vis = (el) => {
          const r = el.getBoundingClientRect();
          return r.width > 40 && r.height > 10;
        };
        let best = null;
        for (const el of document.querySelectorAll('div, li, button, a')) {
          if (!vis(el)) continue;
          const t = (el.innerText || '').replace(/\s+/g, ' ').trim();
          if (!t || t.length > 60) continue;
          if (!/\b(choose|select|pick)\b/i.test(t)) continue;
          if (!/\b(select|choose|change|pick)\s*$/i.test(t)) continue;
          if (/:\s*\S/.test(t)) continue; // already answered
          const core = t.replace(/\b(select|choose|change|pick)\s*$/i, '').trim();
          if (core.length < 3 || !/[a-z]{3}/i.test(core)) continue;
          if (!best || t.length < best.len) {
            const r = el.getBoundingClientRect();
            best = {
              // The affordance sits at the row's right edge.
              x: r.left + r.width - 30,
              y: r.top + r.height / 2,
              label: t,
              len: t.length,
              // "3 Choose Feet" -> "Feet", used to recognise the right panel.
              key: (core.match(/[a-z]{3,}/gi) || [])
                .filter((w) => !/^(choose|select|pick|your)$/i.test(w))
                .pop() || '',
            };
          }
        }
        return best;
      })
      .catch(() => null);
    if (!trigger) break;

    // A row we opened but couldn't drive would otherwise be picked again for ever.
    if (trigger.label === lastLabel && ++stuck >= 2) break;
    if (trigger.label !== lastLabel) stuck = 0;
    lastLabel = trigger.label;

    // Mark what is on screen now, so the panel that opens can be told apart.
    await page
      .evaluate(() => {
        for (const el of document.body.querySelectorAll('*')) {
          const r = el.getBoundingClientRect();
          if (r.width > 0 && r.height > 0) el.setAttribute('data-st-seen', '1');
          else el.removeAttribute('data-st-seen');
        }
      })
      .catch(() => {});

    await page.mouse.click(trigger.x, trigger.y).catch(() => {});
    await page.waitForTimeout(1400);

    // Take the first choice from the panel that opened. Scoring by how many
    // fresh choices a container holds — and preferring one that names the
    // attribute — keeps it off carousels and lazily-rendered footers, which
    // also become "newly visible" while the panel animates in.
    const choice = await page
      .evaluate(
        ({ key, skipSrc }) => {
          const skip = new RegExp(skipSrc, 'i');
          const isChoice = (el) => {
            const r = el.getBoundingClientRect();
            if (r.width < 24 || r.height < 16) return false;
            if (el.disabled || el.getAttribute('aria-disabled') === 'true') return false;
            const t = (el.innerText || '').replace(/\s+/g, ' ').trim();
            return !!t && t.length <= 45 && !skip.test(t);
          };
          const sel =
            'button:not([data-st-seen]), [role=option]:not([data-st-seen]), ' +
            'label:not([data-st-seen]), [class*=option]:not([data-st-seen])';
          let best = null;
          for (const c of document.querySelectorAll(
            'div:not([data-st-seen]), section:not([data-st-seen]), ul:not([data-st-seen])'
          )) {
            const r = c.getBoundingClientRect();
            if (r.width < 120 || r.height < 60) continue;
            const kids = [...c.querySelectorAll(sel)].filter(isChoice);
            if (kids.length < 2) continue;
            const named = !!key && new RegExp(key, 'i').test(c.innerText || '');
            const score = (named ? 1000 : 0) + kids.length - c.querySelectorAll('*').length / 1000;
            if (!best || score > best.score) best = { score, kids };
          }
          if (!best) return null;
          const el = best.kids[0];
          const r = el.getBoundingClientRect();
          return {
            x: r.left + r.width / 2,
            y: r.top + r.height / 2,
            label: (el.innerText || '').replace(/\s+/g, ' ').trim(),
          };
        },
        { key: trigger.key, skipSrc: SKIP_LABELS }
      )
      .catch(() => null);

    if (choice) {
      await page.mouse.click(choice.x, choice.y).catch(() => {});
      await page.waitForTimeout(1400);
      picked.push(`${trigger.key || trigger.label}: ${choice.label}`);
    }

    // These panels commonly stay open on top of the page after a choice, which
    // would block both the next row and the Add-to-cart button underneath.
    // Escape does not always close them, so use their own control.
    await page
      .evaluate(() => {
        const vis = (el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        };
        for (const o of document.querySelectorAll(
          '[class*=overlay], [class*=modal], [class*=drawer], [class*=offcanvas]'
        )) {
          if (!vis(o)) continue;
          const r = o.getBoundingClientRect();
          if (r.width < innerWidth * 0.3 || r.height < 120) continue;
          for (const b of o.querySelectorAll('button, a, [role=button], span')) {
            if (!vis(b)) continue;
            const t = (b.innerText || '').trim();
            const aria = (b.getAttribute('aria-label') || '').toLowerCase();
            if (/^(x|×|close|done|save|apply)$/i.test(t) || aria.includes('close')) {
              b.click();
              return;
            }
          }
        }
      })
      .catch(() => {});
    await page.waitForTimeout(800);
    // A round that opened nothing useful just loops; the stuck guard ends it.
  }

  await page
    .evaluate(() => {
      for (const el of document.querySelectorAll('[data-st-seen]')) el.removeAttribute('data-st-seen');
    })
    .catch(() => {});
  return picked;
}

// Playwright's `.first()` is the first match in DOM order, not the first one a
// shopper can see. Themes routinely leave the platform's stock control in the
// markup with `display:none` and render their own next to it — PrestaShop
// themes hide the default `.add-to-cart` button and add a custom one right
// after. Testing only `.first()` then finds a hidden element, throws the whole
// selector away, and reports "no button found" on a page that plainly has one.
// Walk each selector's matches instead and return the first that is visible.
//
// Capped because a loose selector can match dozens of nodes and each check is a
// round trip; anything a shopper can actually use is near the front of the list.
const MAX_MATCHES_PER_SELECTOR = 15;

export async function firstVisible(page, selectors) {
  for (const selector of [].concat(selectors)) {
    const loc = page.locator(selector);
    // An invalid selector for this browser throws here — skip it.
    const n = await loc.count().catch(() => 0);
    for (let i = 0; i < Math.min(n, MAX_MATCHES_PER_SELECTOR); i++) {
      const el = loc.nth(i);
      if (await el.isVisible().catch(() => false)) return { locator: el, selector, index: i };
    }
  }
  return null;
}

// Same search, but always hands back a locator: falls back to `.first()` when
// nothing is visible, so callers that go on to probe count/visibility keep the
// exact behaviour they had before.
async function firstVisibleOrFirst(page, selector) {
  const hit = await firstVisible(page, [selector]);
  return hit ? hit.locator : page.locator(selector).first();
}

// Load a page ready to be interacted with: clear the cookie/currency gates, and
// come back if confirming one of them navigated us away. Without this a test
// clicks at a modal backdrop and concludes the feature underneath is missing.
async function openForTesting(page, url) {
  const samePath = () => {
    try {
      return new URL(page.url()).pathname === new URL(url).pathname;
    } catch {
      return page.url() === url;
    }
  };
  const resp = await page.goto(url, { waitUntil: 'domcontentloaded' }).catch(() => null);
  await page.waitForTimeout(700);
  await dismissOverlays(page);
  if (!samePath()) {
    await page.goto(url, { waitUntil: 'domcontentloaded' }).catch(() => {});
    await page.waitForTimeout(700);
    await dismissOverlays(page);
  }
  return resp;
}

// What actually sits at the centre of this element — a click goes there, not
// necessarily to the element itself.
async function describeInterceptor(locator) {
  return locator
    .evaluate((el) => {
      const r = el.getBoundingClientRect();
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      if (!top || top === el || el.contains(top) || top.contains(el)) return null;
      const cls = (top.className || '').toString().trim().split(/\s+/).slice(0, 3).join(' ');
      return (top.tagName.toLowerCase() + (cls ? '.' + cls.replace(/\s+/g, '.') : '')).slice(0, 80);
    })
    .catch(() => null);
}

// How a shop words its refusal when a product needs configuring first —
// "Please choose your Feet and Studs", "Select a size", and so on.
const OPTION_REQUIRED_RE =
  'please (choose|select|pick)|choose your|select your|select an? (option|size|colour|color|variant|style)' +
  '|required option|is required|must (choose|select)|make a selection';

// The shop's own words for why it refused, if it said anything. Looks only at
// small visible nodes: matching against the whole body would hand back the page.
async function readBlockingMessage(page) {
  return page
    .evaluate((src) => {
      const re = new RegExp(src, 'i');
      const nodes = document.querySelectorAll(
        '[role=alert], .alert, .error, .warning, .notice, [class*=error], [class*=alert], ' +
          '[class*=warn], [class*=required], [class*=validation], form p, form div, form span'
      );
      for (const el of nodes) {
        const t = (el.innerText || '').trim().replace(/\s+/g, ' ');
        if (!t || t.length > 200 || !re.test(t)) continue;
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        return t;
      }
      return null;
    }, OPTION_REQUIRED_RE)
    .catch(() => null);
}

// Best-effort product configuration: pick a value for any <select> still sitting
// on its placeholder, and tick the first choice in any untouched radio group
// (including swatches, where the radio is hidden behind a styled label).
//
// Deliberately limited to real form controls. Clicking anything that merely
// looks like an option risks hitting "Buy now", a finance calculator, or a link
// off the page — a wrong add-to-cart result is worse than an unconfigured one.
async function chooseRequiredOptions(page) {
  return page
    .evaluate(() => {
      let changed = 0;
      const shown = (el) => {
        if (!el) return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      };
      const placeholder = /^\s*(--|please|choose|select|pick)\b/i;

      for (const sel of document.querySelectorAll('select')) {
        if (sel.disabled || !shown(sel)) continue;
        const current = sel.options[sel.selectedIndex];
        const unset =
          !current || current.value === '' || placeholder.test(current.textContent || '');
        if (!unset) continue;
        const pick = [...sel.options].find(
          (o) => !o.disabled && o.value !== '' && !placeholder.test(o.textContent || '')
        );
        if (!pick) continue;
        sel.value = pick.value;
        sel.dispatchEvent(new Event('input', { bubbles: true }));
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        changed++;
      }

      const groups = new Map();
      for (const radio of document.querySelectorAll('input[type=radio]')) {
        if (radio.disabled) continue;
        const key = radio.name || 'unnamed';
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(radio);
      }
      for (const radios of groups.values()) {
        if (radios.some((r) => r.checked)) continue;
        for (const radio of radios) {
          // A swatch hides the input itself and paints its label instead.
          const label =
            (radio.id && document.querySelector(`label[for="${CSS.escape(radio.id)}"]`)) ||
            radio.closest('label');
          const target = shown(radio) ? radio : shown(label) ? label : null;
          if (!target) continue;
          target.click();
          changed++;
          break;
        }
      }
      return changed;
    })
    .catch(() => 0);
}

async function cartConfirmed(page) {
  return page
    .evaluate(() => {
      const text = document.body.innerText.toLowerCase();
      const modal = document.querySelector(
        '.modal.show, #blockcart-modal, .cart-modal, [class*=added], .cart-content-btn'
      );
      const hints = [
        'added to your cart',
        'added to cart',
        'item added',
        'successfully added',
        'added to basket',
        'added to your basket',
      ];
      return !!modal || hints.some((h) => text.includes(h));
    })
    .catch(() => false);
}

// A shop confirms an add on its own schedule: the cart drawer animates in after
// its own request comes back, and on a page carrying a lot of third-party script
// that lands well past two and a half seconds. Looking once at a fixed delay
// calls a working shop broken for the sake of a couple of hundred milliseconds,
// so look again until it confirms, the shop objects, or the budget runs out.
//
// The first look stays where it was, so everything that confirmed before still
// confirms at the same moment — only the case that used to be reported as a
// failure gets the extra rope.
const CART_CONFIRM_FIRST_CHECK_MS = 2500;
const CART_CONFIRM_EXTRA_MS = 6500;
const CART_CONFIRM_POLL_MS = 400;

async function waitForCartConfirmed(page) {
  await page.waitForTimeout(CART_CONFIRM_FIRST_CHECK_MS);
  const deadline = Date.now() + CART_CONFIRM_EXTRA_MS;
  for (;;) {
    if (await cartConfirmed(page)) return true;
    // A refusal is an answer too — stop waiting for a drawer that is never
    // coming and let the caller report what the shop actually said.
    if (await readBlockingMessage(page)) return false;
    if (Date.now() >= deadline) return false;
    await page.waitForTimeout(CART_CONFIRM_POLL_MS);
  }
}

// One product page: configure it, click Add-to-cart, and if the shop objects,
// read what it said, try to satisfy it and click once more.
async function attemptAddToCart(page, url) {
  // Clear anything sitting over the page first, or the button below it is
  // unreachable no matter how correct the selector is.
  await dismissOverlays(page);

  // Confirming a currency or region gate often reloads onto the home page.
  // Come back — the choice is remembered, so the gate won't reappear.
  if (url && page.url() !== url) {
    await page.goto(url, { waitUntil: 'domcontentloaded' }).catch(() => {});
    await page.waitForTimeout(1200);
    await dismissOverlays(page);
  }

  const hit = await firstVisible(page, ADD_TO_CART_SELECTORS);
  if (!hit) return { hadButton: false, confirmed: false };
  const btn = hit.locator;
  const btnSelector = hit.selector;
  const btnIndex = hit.index;

  // Configure before the first click: many shops disable the button outright
  // until a variant is picked, so clicking first would do nothing at all.
  const preset = await chooseRequiredOptions(page);
  await page.waitForTimeout(preset ? 800 : 0);

  await btn.scrollIntoViewIfNeeded().catch(() => {});
  let clickError = await btn.click({ timeout: 8000 }).then(() => null, (e) => e);
  if (clickError) {
    // Something is in the way. Try once more after another sweep.
    await dismissOverlays(page);
    await btn.scrollIntoViewIfNeeded().catch(() => {});
    clickError = await btn.click({ timeout: 8000 }).then(() => null, (e) => e);
  }
  if (clickError) {
    // Report this as what it is. Saying "clicked but no cart change" when the
    // click never landed sends people to debug a button that works.
    return {
      hadButton: true,
      btnSelector,
      btnIndex,
      confirmed: false,
      clickBlockedBy: (await describeInterceptor(btn)) || 'an overlay',
    };
  }

  if (await waitForCartConfirmed(page)) {
    return { hadButton: true, btnSelector, btnIndex, confirmed: true, configured: preset > 0 };
  }

  // Refused. If the shop explained why, act on it and try once more — the
  // option controls are often only rendered once validation has failed.
  const message = await readBlockingMessage(page);
  if (!message) return { hadButton: true, btnSelector, btnIndex, confirmed: false };

  // Satisfy it: standard controls first, then any bespoke picker widgets.
  const extra = await chooseRequiredOptions(page);
  const widgetPicks = await driveOptionWidgets(page);
  if (extra || widgetPicks.length) {
    await page.waitForTimeout(800);
    await btn.scrollIntoViewIfNeeded().catch(() => {});
    await btn.click({ timeout: 8000 }).catch(() => {});
    if (await waitForCartConfirmed(page)) {
      return { hadButton: true, btnSelector, btnIndex, confirmed: true, configured: true, picks: widgetPicks };
    }
  }

  return {
    hadButton: true,
    btnSelector,
    btnIndex,
    confirmed: false,
    blockedBy: (await readBlockingMessage(page)) || message,
  };
}

// How many candidate product pages the tests that need a product try.
const MAX_PRODUCT_ATTEMPTS = 6;

// Open candidate product pages until one can actually be added to the cart.
// Keeps going past a product that needs options the tester can't set, rather
// than condemning the whole shop on the strength of the first one. Shared by
// the add-to-cart, checkout and payment tests.
// `trace` is optional: the add-to-cart test passes one so a failure comes back
// with the button's markup and a picture of the page, while the checkout test —
// which only needs *an* item in the cart — passes none.
async function addFirstProductToCart(context, candidates, trace = null) {
  const page = await context.newPage();
  const tried = [];
  try {
    for (const url of candidates.slice(0, MAX_PRODUCT_ATTEMPTS)) {
      const resp = await page.goto(url, { waitUntil: 'domcontentloaded' }).catch(() => null);
      if (!resp || !resp.ok()) {
        trace?.find({ label: 'Product page did not load', url, status: respStatus(resp) });
        continue;
      }

      const r = await attemptAddToCart(page, url);
      if (!r.hadButton) {
        // Likely a listing page — try the next candidate.
        trace?.find({ label: 'No Add-to-cart button on this page', url, detail: 'Probably a listing page, not a product page' });
        continue;
      }
      if (r.confirmed) {
        trace?.ok(`Added to cart from ${url}`, r.picks?.length ? `after choosing ${r.picks.join(', ')}` : '');
        return {
          loaded: true,
          hadButton: true,
          url,
          confirmed: true,
          configured: !!r.configured,
          picks: r.picks || [],
        };
      }
      trace?.find({
        label: 'Add-to-cart did not confirm',
        url,
        detail: r.blockedBy
          ? `The shop said: "${r.blockedBy}"`
          : r.clickBlockedBy
            ? `${r.clickBlockedBy} was covering the button`
            : 'The button was clicked but the cart did not change',
      });
      tried.push({
        url,
        blockedBy: r.blockedBy || null,
        clickBlockedBy: r.clickBlockedBy || null,
        btnSelector: r.btnSelector || '',
        btnIndex: r.btnIndex || 0,
      });
    }

    if (tried.length) {
      // Prefer a product that told us why, since that is the useful diagnosis.
      const explained = tried.find((t) => t.blockedBy) || tried.find((t) => t.clickBlockedBy);
      const best = explained || tried[0];
      // Go back to the product that best explains the failure and capture it
      // there, with the button ringed — the page has moved on by now.
      if (trace) {
        await page.goto(best.url, { waitUntil: 'domcontentloaded' }).catch(() => {});
        await page.waitForTimeout(800);
        // Same match that was clicked, not the first in the DOM — on themes that
        // keep a hidden stock button those are different elements.
        const btn = best.btnSelector ? page.locator(best.btnSelector).nth(best.btnIndex || 0) : null;
        if (btn && (await btn.count().catch(() => 0))) {
          await trace.element('Add-to-cart button', btn);
          await trace.shot(page, btn);
        } else {
          await trace.shot(page);
        }
        trace.on(best.url);
      }
      return {
        loaded: true,
        hadButton: true,
        confirmed: false,
        url: best.url,
        blockedBy: best.blockedBy || null,
        clickBlockedBy: best.clickBlockedBy || null,
        triedCount: tried.length,
      };
    }
    if (trace && candidates.length) {
      await page.goto(candidates[0], { waitUntil: 'domcontentloaded' }).catch(() => {});
      await trace.shot(page);
    }
    return { loaded: candidates.length > 0, hadButton: false, confirmed: false, url: null };
  } finally {
    await page.close().catch(() => {});
  }
}

// Every distinct same-origin link the crawl saw, in the order it found them.
// The functionality tests work from this rather than guessing URL patterns.
const crawledLinks = (results) => [...new Set(results.pages.flatMap((p) => p.internalLinks))];

// Category/listing pages discovered during the crawl.
function pickListingPages({ host, results }) {
  return crawledLinks(results).filter((u) => {
    try {
      const { hostname, pathname } = new URL(u);
      return hostname === host && !NON_PRODUCT_RE.test(pathname) && pathname.length > 1;
    } catch {
      return false;
    }
  });
}

async function testProductAddToCart(context, shared) {
  const t = new Trace('Product page + Add to cart');
  const candidates = await getProductCandidates(context, shared);
  if (!candidates.length) {
    t.bad('Looked for a product page to test', 'no product links found on the crawled pages');
    t.fix('The tester recognises product cards by class and by product-looking links. If this shop has products, its grid markup is unfamiliar.');
    return t.skip('No product page detected');
  }
  t.ok(`Found ${candidates.length} candidate product page(s)`, `will try up to ${Math.min(candidates.length, MAX_PRODUCT_ATTEMPTS)}`);

  const r = await addFirstProductToCart(context, candidates, t);
  if (r.confirmed) {
    return t.pass(
      `Add-to-cart confirmed on ${r.url}` +
        (r.picks && r.picks.length
          ? ` (after choosing ${r.picks.join(', ')})`
          : r.configured
            ? ' (after choosing the required options)'
            : '')
    );
  }
  // The shop refused and said why — it is enforcing its own rules, not broken.
  // Reporting this as a failure sends people to check a page that works.
  if (r.blockedBy) {
    t.bad('Clicked Add-to-cart', `the shop refused: "${r.blockedBy}"`);
    t.fix(`This is the shop enforcing its own rules, not a fault. The product needs an option the tester can't set: "${r.blockedBy}".`);
    return t.skip(
      `Could not complete Add-to-cart: the product needs options this tester can't set. ` +
        `${r.url} says: "${r.blockedBy}" (tried ${r.triedCount} product page(s))`
    );
  }
  // A real finding: something is covering the button, and a shopper would hit
  // the same wall. Named precisely so it isn't confused with a broken button.
  if (r.clickBlockedBy) {
    t.bad('Tried to click Add-to-cart', `${r.clickBlockedBy} intercepted the click`);
    t.fix(`\`${r.clickBlockedBy}\` sits on top of the Add-to-cart button and never closes. A shopper hits the same wall — check its z-index or its dismiss handler.`);
    return t.fail(
      `Add-to-cart could not be clicked on ${r.url} — ${r.clickBlockedBy} is covering it ` +
        `(an overlay or modal that did not close)`
    );
  }
  if (r.hadButton) {
    t.bad('Clicked Add-to-cart and watched for up to 9s', 'no cart modal, no confirmation text, no cart change');
    t.fix('The button is there and clickable but the cart never changes. Check the add-to-cart request in the network tab and the console for a JS error.');
    return t.fail(`Clicked Add-to-cart on ${r.url} but no cart change detected`);
  }
  t.bad(`Opened ${Math.min(candidates.length, MAX_PRODUCT_ATTEMPTS)} candidate page(s)`, 'none had an Add-to-cart button');
  return t.skip(
    r.loaded
      ? `Pages load but no Add-to-cart button found (tried ${Math.min(candidates.length, MAX_PRODUCT_ATTEMPTS)} candidate(s))`
      : 'No reachable product page found'
  );
}

// Filter-panel container selectors (PrestaShop faceted search, amazzingfilter,
// WooCommerce widgets, generic filter sidebars).
const FILTER_PANEL_SELECTORS = [
  '#af_form', '.af_filter', '#amazzingfilter',
  '#search_filters', '.facet', '#js-product-search-filters',
  '.widget_layered_nav', '[id*=filter]', '[class*=facet]',
  // A row of "Size / Material / Colour" pills that open their options in a
  // popup. Common in client-rendered storefronts, which often keep the old
  // server-rendered form in the DOM as visibility:hidden — so these must be
  // matched on their own rather than relying on the legacy markup.
  '[class*=filter-buttons]', '[class*=filterButtons]',
  '[class*=filter-bar]', '[class*=filter-sort]',
];

// Whether a located element exists and is on show.
const isUsable = async (loc) => (await loc.count().catch(() => 0)) && (await loc.isVisible().catch(() => false));

async function testProductFilters(context, shared) {
  const t = new Trace('Product filters (faceted search)');
  // Try the plural, category-looking URLs first ("/chesterfield-sofas" ahead of
  // "/quick-shipping"), and look at more of them — with only four attempts a
  // site whose nav leads with info pages never reaches a real listing.
  const all = pickListingPages(shared);
  const categoryish = (u) => {
    try {
      const p = new URL(u).pathname.toLowerCase();
      return /(sofas|chairs|beds|stools|products?|shop|category|categories|collections?|range|all)\b|s\/?$/.test(p);
    } catch {
      return false;
    }
  };
  const listings = [...all.filter(categoryish), ...all.filter((u) => !categoryish(u))].slice(0, 8);
  if (!listings.length) {
    t.bad('Looked for a category or listing page to filter', 'the crawl found none');
    return t.skip('No category/listing page found');
  }
  t.ok(`Found ${listings.length} listing page(s) to try`);
  const page = await context.newPage();

  try {
    for (const listing of listings) {
      const resp = await openForTesting(page, listing);
      if (!resp || !resp.ok()) {
        t.find({ label: 'Listing page did not load', url: listing, status: respStatus(resp) });
        continue;
      }
      await page.waitForTimeout(1500);

      const panelHit = await firstVisible(page, FILTER_PANEL_SELECTORS);
      if (!panelHit) {
        t.find({ label: 'No visible filter panel on this listing', url: listing });
        continue;
      }
      // The selector drives the descendant lookups below; the locator is the one
      // panel that is actually on show, and is what the screenshots frame.
      const panel = panelHit.selector;
      const panelLoc = panelHit.locator;
      t.on(page).ok(`Opened ${listing} and found a filter panel`, panel);

      const before = await countProducts(page);

      // Prefer a checkbox; else a real facet link (not href="#").
      let option = await firstVisibleOrFirst(page, `${panel} input[type=checkbox]`);
      if (!(await isUsable(option))) {
        option = await firstVisibleOrFirst(page, `${panel} a[href]:not([href="#"]):not([href=""])`);
      }

      // Nothing on show: the facets are probably behind "Size" / "Colour"
      // buttons that open a popup. Open the first one and look again — the
      // options exist in the DOM but are hidden until then.
      let openedVia = null;
      if (!(await isUsable(option))) {
        const trigger = await page
          .evaluate(() => {
            const vis = (el) => {
              const r = el.getBoundingClientRect();
              return r.width > 20 && r.height > 10;
            };
            for (const b of document.querySelectorAll(
              '[class*=filter] button, [class*=Filter] button, button[class*=filter], button[class*=facet]'
            )) {
              if (!vis(b)) continue;
              const t = (b.innerText || '').replace(/\s+/g, ' ').trim();
              // A facet name is a short label; skip "Sort by", "Clear all" etc.
              if (!t || t.length > 22 || /sort|clear|reset|apply|close/i.test(t)) continue;
              const r = b.getBoundingClientRect();
              return { x: r.left + r.width / 2, y: r.top + r.height / 2, label: t };
            }
            return null;
          })
          .catch(() => null);
        if (trigger) {
          await page.mouse.click(trigger.x, trigger.y).catch(() => {});
          await page.waitForTimeout(1400);
          openedVia = trigger.label;
          // The popup is often portalled outside the panel, so search the page.
          // Label before checkbox: these UIs hang the handler off the label, and
          // clicking the bare input changes nothing.
          const revealed = await firstVisible(
            page,
            ['label', '[role=option]', 'input[type=checkbox]'].map(
              (sel) => `${panel} ${sel}, [class*=popup] ${sel}, [class*=drawer] ${sel}`
            )
          );
          if (revealed) option = revealed.locator;
        }
      }

      if (!(await isUsable(option))) {
        t.step('Looked for a filter option to click', 'the panel offers none that is visible', null);
        await t.shot(page, panelLoc);
        return t.pass(`Filter panel present (${panel}); no clickable option to exercise`);
      }
      await t.element('Filter option clicked', option);

      const urlBefore = page.url();
      await option.scrollIntoViewIfNeeded().catch(() => {});
      await option.click({ timeout: 8000 }).catch(() => {});
      t.ok(`Clicked a filter option${openedVia ? ` after opening "${openedVia}"` : ''}`, `${before} product(s) on the page before`);
      await page.waitForTimeout(3500);
      await page.waitForLoadState('domcontentloaded').catch(() => {});
      const after = await countProducts(page);

      const via = openedVia ? ` via "${openedVia}"` : '';
      if (page.url() !== urlBefore || after !== before) {
        t.ok('Checked the grid afterwards', `products ${before} → ${after}`);
        return t.pass(`Filter applied${via} (products ${before} → ${after})`);
      }
      t.step('Checked the grid afterwards', `still ${before} product(s) and the same URL — the click may have done nothing, or the filter may genuinely match everything`, null);
      await t.shot(page, panelLoc);
      t.fix('Worth an eye: the filter was clicked but neither the URL nor the product count moved. Confirm by hand that the facet filters.');
      return t.pass(`Filter panel present (${panel})${via}; interaction inconclusive (products stayed at ${before})`);
    }
    t.bad(`Tried ${listings.length} listing page(s)`, 'none had a filter panel the tester recognises');
    return t.skip('No product filter panel detected on listing pages');
  } finally {
    await page.close().catch(() => {});
  }
}

// Where a shop's checkout normally lives. Shared so the checkout test and the
// payment test are always looking at the same page.
const checkoutPaths = (start) => [
  new URL('/order', start).toString(),
  new URL('/checkout', start).toString(),
  new URL('/index.php?controller=order', start).toString(),
];

async function testCheckout(context, shared) {
  const t = new Trace('Checkout page reachable');
  const { start } = shared;
  const page = await context.newPage();
  try {
    // Checkout usually redirects away when the cart is empty — ensure an item.
    const candidates = await getProductCandidates(context, shared);
    if (candidates.length) {
      const added = await addFirstProductToCart(context, candidates);
      t.step('Put an item in the cart first, so checkout does not bounce to an empty cart',
        added.confirmed ? `added from ${added.url}` : 'could not add anything to the cart', added.confirmed);
    } else {
      t.step('No product found to put in the cart', 'checkout may redirect to an empty cart', null);
    }

    const urls = checkoutPaths(start);
    for (const u of urls) {
      const resp = await page.goto(u, { waitUntil: 'domcontentloaded' }).catch(() => null);
      if (!resp || !resp.ok()) {
        t.find({ label: 'Checkout path not reachable', url: u, status: respStatus(resp) });
        continue;
      }
      await page.waitForTimeout(1200);
      const sig = await page.evaluate(() => {
        const t = document.body.innerText.toLowerCase();
        const hasForm = !!document.querySelector(
          '#checkout, .checkout, #order, [id*=checkout], input[name*=address], .cart-summary, #cart-summary, .order-confirmation'
        );
        const hasWords = /checkout|personal information|billing|shipping address|payment method|order summary/i.test(t);
        const isEmpty = /your (shopping )?cart is empty|there are no more items|cart is empty/i.test(t);
        return { hasForm, hasWords, isEmpty, url: location.href };
      });
      if (sig.isEmpty) {
        t.bad(`Opened ${sig.url}`, 'the page says the cart is empty');
        await t.shot(page);
        t.fix('Checkout itself was not reached — nothing could be added to the cart, so this says more about Add-to-cart than about checkout.');
        return t.skip('Checkout redirected to empty cart (could not add an item)');
      }
      if (sig.hasForm || sig.hasWords) {
        t.on(page).ok(`Opened ${sig.url}`, sig.hasForm ? 'a checkout form is present' : 'the page reads as a checkout');
        // Hand the payment test the URL that actually worked, so it doesn't
        // repeat the hunt through the common paths.
        cacheFor(shared.results).checkoutUrl = sig.url;
        return t.pass(`Checkout reachable: ${sig.url}`);
      }
      t.find({ label: 'Loaded, but does not look like a checkout', url: sig.url });
    }
    t.bad(`Tried ${urls.length} common checkout path(s)`, 'none produced a checkout page');
    await t.shot(page);
    t.fix('If checkout lives somewhere other than /order or /checkout, this test cannot find it — worth adding a custom test case for the real path.');
    return t.skip('No reachable checkout page found (tried /order, /checkout)');
  } finally {
    await page.close().catch(() => {});
  }
}

/* ---------------- Payment gateway ----------------
 *
 * A checkout advertises its payment providers two ways, so both are matched.
 * `host` is the domain a script, iframe or XHR came from — the only trace an
 * embedded card form leaves, since the fields themselves live inside the
 * provider's iframe. `text` is the label the checkout gives the option, which
 * is all there is to go on for a redirect gateway like PayPal or Klarna: it is
 * a radio button and nothing more until the shopper commits.
 *
 * Exported with the matcher below so the table can be tested without a browser.
 */
export const PAYMENT_PROVIDERS = [
  { name: 'Stripe', host: /(^|\.)(stripe\.com|stripe\.network)$/i, text: /\bstripe\b/i },
  { name: 'PayPal', host: /(^|\.)(paypal\.com|paypalobjects\.com)$/i, text: /\bpaypal\b/i },
  { name: 'Braintree', host: /(^|\.)(braintreegateway\.com|braintree-api\.com)$/i, text: /\bbraintree\b/i },
  { name: 'Klarna', host: /(^|\.)(klarna\.com|klarnaservices\.com|klarnacdn\.net)$/i, text: /\bklarna\b/i },
  { name: 'Clearpay / Afterpay', host: /(^|\.)(clearpay\.co\.uk|afterpay\.com)$/i, text: /\b(clearpay|afterpay)\b/i },
  { name: 'Adyen', host: /(^|\.)adyen\.com$/i, text: /\badyen\b/i },
  { name: 'Worldpay', host: /(^|\.)worldpay\.(com|co\.uk)$/i, text: /\bworldpay\b/i },
  { name: 'Opayo / Sage Pay', host: /(^|\.)(sagepay\.(com|co\.uk)|opayo\.(co\.uk|eu))$/i, text: /\b(opayo|sage ?pay)\b/i },
  { name: 'Checkout.com', host: /(^|\.)checkout\.com$/i, text: /\bcheckout\.com\b/i },
  { name: 'Mollie', host: /(^|\.)mollie\.com$/i, text: /\bmollie\b/i },
  { name: 'Square', host: /(^|\.)(squareup\.com|squarecdn\.com)$/i, text: /\bsquare\b/i },
  { name: 'Amazon Pay', host: /(^|\.)(payments-amazon\.com|amazonpay\.com|payments\.amazon\.(com|co\.uk))$/i, text: /\bamazon ?pay\b/i },
  { name: 'Google Pay', host: /(^|\.)pay\.google\.com$/i, text: /\bg(oogle) ?pay\b/i },
  // No script host of its own: Apple Pay is a browser API plus a server-side
  // merchant handshake, so the button's label is the only thing on the page.
  { name: 'Apple Pay', host: null, text: /\bapple ?pay\b/i },
  { name: 'Authorize.net', host: /(^|\.)authorize\.net$/i, text: /\bauthorize\.net\b/i },
  { name: 'Barclaycard', host: /(^|\.)barclaycard(smartpay)?\.(com|co\.uk)$/i, text: /\bbarclaycard\b/i },
  { name: 'Global Payments / Realex', host: /(^|\.)(globalpay(ments)?\.com|realexpayments\.com|globaliris\.com)$/i, text: /\b(global payments|realex)\b/i },
  { name: 'Cybersource', host: /(^|\.)cybersource\.com$/i, text: /\bcybersource\b/i },
  { name: 'Elavon', host: /(^|\.)(elavon\.(com|co\.uk)|convergepay\.com)$/i, text: /\belavon\b/i },
  { name: 'takepayments', host: /(^|\.)takepayments\.com$/i, text: /\btakepayments\b/i },
  { name: 'SumUp', host: /(^|\.)sumup\.(com|co\.uk)$/i, text: /\bsumup\b/i },
  { name: 'Revolut', host: /(^|\.)revolut\.com$/i, text: /\brevolut\b/i },
  { name: 'GoCardless', host: /(^|\.)gocardless\.com$/i, text: /\bgocardless\b/i },
  { name: 'Nochex', host: /(^|\.)nochex\.com$/i, text: /\bnochex\b/i },
  { name: 'Razorpay', host: /(^|\.)razorpay\.com$/i, text: /\brazorpay\b/i },
  { name: 'PayU', host: /(^|\.)payu\.(in|com)$/i, text: /\bpayu\b/i },
  { name: 'CCAvenue', host: /(^|\.)ccavenue\.com$/i, text: /\bccavenue\b/i },
  { name: 'Cashfree', host: /(^|\.)cashfree\.com$/i, text: /\bcashfree\b/i },
  { name: 'Paytm', host: /(^|\.)paytm\.(in|com)$/i, text: /\bpaytm\b/i },
  { name: 'PhonePe', host: /(^|\.)phonepe\.com$/i, text: /\bphonepe\b/i },
];

// Which network failures mean the gateway is down for shoppers, and which only
// mean the browser declined what it was given. A name that will not resolve or
// a connection that is refused is unambiguous and worth failing a run over.
// ERR_ABORTED is what a torn-down payment iframe looks like; ORB and client
// blocks are the browser rejecting a response the provider did send (a 404 page
// returned to a <script> request comes back this way). Those get reported, not
// failed — this test never submits anything, so a probe being turned away is an
// ordinary outcome and must not cry wolf.
const GATEWAY_DOWN_RE =
  /ERR_(NAME_NOT_RESOLVED|NAME_RESOLUTION_FAILED|CONNECTION_[A-Z_]+|ADDRESS_UNREACHABLE|INTERNET_DISCONNECTED|TIMED_OUT|EMPTY_RESPONSE|SSL_[A-Z_]+|CERT_[A-Z_]+)/i;

/**
 * Whether one payment-provider request means the gateway is down. This is the
 * line between a failed run and a note on a passing one, so it is exported and
 * pinned by tests rather than left inline.
 *
 * @param {{status: number|'failed', error?: string}} hit
 */
export function isGatewayDown({ status, error = '' } = {}) {
  return status === 'failed' ? GATEWAY_DOWN_RE.test(String(error)) : Number(status) >= 500;
}

/* ---------------- Test vs live credentials ----------------
 *
 * A shop left on its gateway's test credentials looks perfectly healthy: the
 * card form loads, the page behaves, the tester passes it. It just takes no
 * money. That is the most expensive defect a shop can carry and nothing else
 * here would catch it, so it gets checked explicitly.
 *
 * Matched on what the page hands its gateway: the publishable key (which says
 * which side of the account it belongs to) and the provider's own test hosts.
 * Both live in inline script config and in script/iframe URLs, not in the
 * visible text, so this reads the page's markup rather than its words.
 */
export const GATEWAY_TEST_SIGNALS = [
  { name: 'Stripe test key', re: /\b[sp]k_test_[A-Za-z0-9]{6,}/ },
  { name: 'PayPal sandbox', re: /sandbox\.paypal\.com|client-id=sb(&|$|["'])/i },
  { name: 'Braintree sandbox', re: /sandbox_[a-z0-9]{6,}|braintree.{0,40}sandbox/i },
  { name: 'Klarna playground', re: /playground\.klarna\.com/i },
  { name: 'Adyen test', re: /checkoutshopper-test\.adyen\.com|-test\.adyen\.com/i },
  { name: 'Worldpay test', re: /try\.access\.worldpay\.com|secure-test\.worldpay\.com/i },
  { name: 'Opayo / Sage Pay test', re: /pi-test\.sagepay\.com|test\.sagepay\.com|sandbox\.opayo/i },
  { name: 'Checkout.com sandbox', re: /api\.sandbox\.checkout\.com|\bpk_sbox_[A-Za-z0-9]{6,}/i },
  { name: 'Square sandbox', re: /sandbox\.web\.squarecdn\.com|sandbox\.squareup\.com/i },
  { name: 'Authorize.net test', re: /\b(api)?test\.authorize\.net/i },
  { name: 'Cybersource test', re: /testflex\.cybersource\.com/i },
  { name: 'Amazon Pay sandbox', re: /payments-sandbox\.amazon\./i },
  { name: 'Razorpay test key', re: /\brzp_test_[A-Za-z0-9]{6,}/ },
  { name: 'PayU test', re: /\btest\.payu\.in/i },
];

// The reassuring half. Reported when found so a passing row says which set of
// credentials it saw, rather than leaving "no test signals" to be inferred.
export const GATEWAY_LIVE_SIGNALS = [
  { name: 'Stripe live key', re: /\b[sp]k_live_[A-Za-z0-9]{6,}/ },
  { name: 'Adyen live', re: /checkoutshopper-live\.adyen\.com/i },
  { name: 'Opayo / Sage Pay live', re: /pi-live\.sagepay\.com|live\.sagepay\.com/i },
  { name: 'Worldpay live', re: /secure\.worldpay\.com|(^|\/\/)access\.worldpay\.com/i },
  { name: 'Razorpay live key', re: /\brzp_live_[A-Za-z0-9]{6,}/ },
  { name: 'Braintree production key', re: /production_[a-z0-9]{6,}/i },
];

/**
 * Which set of gateway credentials a checkout's markup is using. Pure, and
 * exported so the tables can be pinned against real key formats without a
 * browser. The test itself runs these same patterns inside the page — a
 * checkout's inline config runs to megabytes and is not worth shipping out.
 */
export function matchGatewayMode(config = '') {
  const text = String(config || '');
  return {
    test: GATEWAY_TEST_SIGNALS.filter((s) => s.re.test(text)).map((s) => s.name),
    live: GATEWAY_LIVE_SIGNALS.filter((s) => s.re.test(text)).map((s) => s.name),
  };
}

// Hosts where test credentials are the *correct* answer. Whether a shop is
// meant to be taking real money is not something the tester can know, so it
// goes on what the domain says about itself and says so in the row.
const NON_PRODUCTION_HOST_RE =
  /(^|[.-])(staging|stage|dev|develop|development|test|testing|qa|uat|sandbox|preprod|preview|demo|beta)([.-]|$)|\.(local|test|localhost|internal|invalid|example)$|^(localhost|127\.0\.0\.1|\[::1\])$/i;

/** Whether this hostname names itself as somewhere other than production. */
export function isNonProductionHost(hostname) {
  return NON_PRODUCTION_HOST_RE.test(String(hostname || ''));
}

// Payment options that involve no gateway at all. Worth naming separately: a
// checkout that offers only these has no gateway to be broken, and reporting
// "no payment provider found" without saying so reads like a fault.
const OFFLINE_PAYMENT_METHODS = [
  { name: 'Bank transfer', text: /bank (transfer|deposit)|wire transfer|\bbacs\b|direct debit/i },
  { name: 'Cash on delivery', text: /cash on delivery|pay on delivery|cash on collection/i },
  { name: 'Cheque', text: /cheque|money order/i },
  { name: 'Pay by invoice', text: /pay(ment)? by invoice|invoice payment|purchase order/i },
  { name: 'Pay in store', text: /pay (in|at) (the )?(store|shop|counter)/i },
];

/**
 * Which payment providers a checkout is using, from the hosts the page fetched
 * from and the text of its payment section. Pure: no browser, no network.
 *
 * `loaded` is a provider whose own code ran on the page — the strongest signal
 * there is. `named` is one that is only offered by name, which is the normal
 * state of a redirect gateway before the shopper commits. Both are reported;
 * neither is treated as better or worse than the other.
 */
export function matchPaymentProviders({ hosts = [], text = '' } = {}) {
  const byHost = new Map();
  // A page that gave up nothing is a normal outcome here, and a default
  // parameter does not cover an explicit null.
  for (const raw of Array.isArray(hosts) ? hosts : []) {
    const host = String(raw || '');
    if (!host) continue;
    const hit = PAYMENT_PROVIDERS.find((p) => p.host && p.host.test(host));
    if (hit && !byHost.has(hit.name)) byHost.set(hit.name, host);
  }
  const body = String(text || '');
  return {
    loaded: [...byHost].map(([name, host]) => ({ name, host })),
    named: PAYMENT_PROVIDERS.filter((p) => p.text && !byHost.has(p.name) && p.text.test(body)).map((p) => p.name),
    offline: OFFLINE_PAYMENT_METHODS.filter((m) => m.text.test(body)).map((m) => m.name),
  };
}

// The payment section, and the card fields inside it. Kept apart from the
// provider table because these are the shop's own markup, not the provider's.
const PAYMENT_BLOCK_SELECTORS = [
  '#checkout-payment-step',
  '.payment-options',
  '#payment-options',
  '.wc_payment_methods',
  '#payment_method',
  '.payment-methods',
  '[class*=payment-option]',
  '[class*=payment-method]',
  '[class*=payment_method]',
  'section[id*=payment]',
  'div[id*=payment]',
];

const CARD_FIELD_SELECTORS = [
  'input[autocomplete="cc-number"]',
  'input[name*="cardnumber" i]',
  'input[name*="card_number" i]',
  'input[name*="ccnumber" i]',
  'input[id*="cardnumber" i]',
  'iframe[name*="card" i]',
  'iframe[title*="card" i]',
  'iframe[title*="secure payment" i]',
  'iframe[src*="card" i]',
];

/**
 * What the checkout offers to pay with, and whether it loads.
 *
 * Deliberately read-only: it puts an item in the cart, opens the checkout and
 * looks. It does not type card details and it does not place an order — no
 * automated test should be putting transactions through a live shop, and the
 * providers' own test cards only work against test keys the tester has no way
 * of knowing about. So the verdict is informational by design: it reports what
 * is there, and fails only for something a real shopper would hit too — a
 * provider that is down or unreachable.
 */
// A provider request that did not come back cleanly, and how it is named.
const hitNotOk = (h) => h.status === 'failed' || Number(h.status) >= 400;
const hitLabel = (h) => (h.status === 'failed' ? h.error : `HTTP ${h.status}`);

async function testPaymentGateway(context, shared) {
  const t = new Trace('Payment gateway on checkout');
  const { start, results } = shared;
  const page = await context.newPage();

  // Every payment-provider request this page makes, with what came back.
  // `watchNetwork` drops third-party GETs — and a gateway's card form is
  // exactly that — so this test keeps its own tally.
  const hits = [];
  const seen = new Set();
  const record = (url, status, error = '') => {
    let host = '';
    try {
      host = new URL(url).hostname;
    } catch {
      return;
    }
    const hit = PAYMENT_PROVIDERS.find((p) => p.host && p.host.test(host));
    if (!hit) return;
    const key = `${hit.name}|${status}|${new URL(url).pathname}`;
    if (seen.has(key) || hits.length >= 40) return;
    seen.add(key);
    hits.push({ provider: hit.name, host, url, status, error });
  };
  const onResponse = (resp) => record(resp.url(), resp.status());
  const onFailed = (req) => record(req.url(), 'failed', (req.failure() && req.failure().errorText) || 'request failed');
  page.on('response', onResponse);
  page.on('requestfailed', onFailed);

  try {
    // The checkout test ran first and left an item in the cart — same browser
    // context, so the cart is still there. Only pay for adding one when that
    // test never got as far as a working checkout URL.
    const known = cacheFor(results).checkoutUrl;
    if (known) {
      t.step('Reusing the checkout URL the previous test reached', known, null);
    } else {
      const candidates = await getProductCandidates(context, shared);
      if (candidates.length) {
        const added = await addFirstProductToCart(context, candidates);
        t.step('Put an item in the cart first, so the checkout does not bounce to an empty cart',
          added.confirmed ? `added from ${added.url}` : 'could not add anything to the cart', added.confirmed);
      } else {
        t.step('No product found to put in the cart', 'the checkout may redirect to an empty cart', null);
      }
    }

    const urls = known
      ? [known, ...checkoutPaths(start).filter((u) => u !== known)]
      : checkoutPaths(start);

    for (const u of urls) {
      const resp = await page.goto(u, { waitUntil: 'domcontentloaded' }).catch(() => null);
      if (!resp || !resp.ok()) {
        t.find({ label: 'Checkout path not reachable', url: u, status: respStatus(resp) });
        continue;
      }
      // Payment iframes are third-party and slow, and a consent wall sitting on
      // top of the page would be all the screenshot showed.
      await dismissOverlays(page);
      await page.waitForTimeout(2500);

      const sig = await page.evaluate(
        ({ blockSels, cardSels, testSigs, liveSigs }) => {
          const first = (sels) => {
            for (const s of sels) {
              try {
                const el = document.querySelector(s);
                if (el) return { el, sel: s };
              } catch {
                /* a selector this browser rejects is not a finding */
              }
            }
            return null;
          };
          const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
          const body = clean(document.body ? document.body.innerText : '');

          const block = first(blockSels);
          const card = first(cardSels);

          // Option labels come from the radios a checkout uses to list its
          // methods, plus the rows that hold them. Read inside the payment
          // block where there is one: the footer's Visa/Mastercard badges are
          // on nearly every shop and say nothing about what checkout accepts.
          const scope = block ? block.el : document;
          const labels = [];
          for (const radio of scope.querySelectorAll('input[type=radio], input[type=checkbox]')) {
            const lab =
              (radio.id && document.querySelector(`label[for="${CSS.escape(radio.id)}"]`)) ||
              radio.closest('label') ||
              radio.parentElement;
            const text = clean(lab ? lab.innerText || lab.getAttribute('aria-label') : '');
            if (text && text.length < 90 && !labels.includes(text)) labels.push(text);
            if (labels.length >= 12) break;
          }

          const hosts = new Set();
          for (const el of document.querySelectorAll('script[src], iframe[src]')) {
            try {
              hosts.add(new URL(el.getAttribute('src'), document.baseURI).hostname);
            } catch {
              /* a malformed src tells us nothing */
            }
          }

          // Which credentials the page hands its gateway. Matched in here
          // rather than out in the test: a checkout's inline config runs to
          // megabytes and only the verdict needs to leave the page. The
          // patterns come from the one table, passed in as sources.
          let config = '';
          for (const el of document.querySelectorAll('script')) {
            config += ` ${el.getAttribute('src') || ''} ${(el.textContent || '').slice(0, 20000)}`;
            if (config.length > 400000) break;
          }
          for (const el of document.querySelectorAll('iframe[src], form[action], link[href]')) {
            config += ` ${el.getAttribute('src') || el.getAttribute('action') || el.getAttribute('href') || ''}`;
          }
          const matchAll = (list) =>
            list
              .filter((s) => {
                try {
                  return new RegExp(s.source, s.flags).test(config);
                } catch {
                  return false;
                }
              })
              .map((s) => s.name);

          return {
            testMode: matchAll(testSigs),
            liveMode: matchAll(liveSigs),
            url: location.href,
            secure: location.protocol === 'https:',
            isEmpty: /your (shopping )?cart is empty|there are no more items|cart is empty/i.test(body),
            looksLikeCheckout:
              !!block ||
              !!card ||
              !!document.querySelector('#checkout, .checkout, #order, [id*=checkout], input[name*=address]') ||
              /checkout|billing|shipping address|payment method|order summary/i.test(body),
            blockSel: block ? block.sel : '',
            blockText: (block ? clean(block.el.innerText) : body).slice(0, 4000),
            cardSel: card ? card.sel : '',
            labels,
            hosts: [...hosts].slice(0, 300),
          };
        },
        {
          blockSels: PAYMENT_BLOCK_SELECTORS,
          cardSels: CARD_FIELD_SELECTORS,
          // RegExp does not survive the trip into the page, so the table's
          // patterns go over as source + flags and are rebuilt in there.
          testSigs: GATEWAY_TEST_SIGNALS.map((s) => ({ name: s.name, source: s.re.source, flags: s.re.flags })),
          liveSigs: GATEWAY_LIVE_SIGNALS.map((s) => ({ name: s.name, source: s.re.source, flags: s.re.flags })),
        }
      );

      if (sig.isEmpty) {
        t.bad(`Opened ${sig.url}`, 'the page says the cart is empty');
        await t.shot(page);
        t.fix('The payment step was never reached — nothing could be added to the cart, so this says more about Add-to-cart than about the gateway.');
        return t.skip('Checkout redirected to empty cart, so no payment step to inspect');
      }
      if (!sig.looksLikeCheckout) {
        t.find({ label: 'Loaded, but does not look like a checkout', url: sig.url });
        continue;
      }

      t.on(page).ok('Opened the checkout', sig.url);
      if (!sig.secure) {
        t.bad('Checked the checkout is served over HTTPS', `it is ${new URL(sig.url).protocol}//`);
        t.find({
          label: 'Checkout is not served over HTTPS',
          url: sig.url,
          detail: 'Card details entered here would cross the network in the clear, and most gateways refuse to run on an insecure page',
        });
      }

      const providers = matchPaymentProviders({
        hosts: [...sig.hosts, ...hits.map((h) => h.host)],
        text: `${sig.blockText} ${sig.labels.join(' | ')}`,
      });

      if (sig.blockSel) t.ok('Found the payment section', sig.blockSel);
      else t.step('No payment section markup recognised', 'read the whole page text instead', null);
      if (sig.labels.length) t.step('Payment options listed on the page', sig.labels.join(' / '), null);
      if (sig.cardSel) t.ok('Card fields are present on the page', sig.cardSel);
      // "Wired in", not "loaded": the host comes off the page's own script and
      // iframe tags, which say the shop asked for the provider — whether the
      // provider answered is the request tally underneath.
      for (const p of providers.loaded) {
        const mine = hits.filter((h) => h.provider === p.name);
        const answered = mine.filter((h) => h.status !== 'failed' && Number(h.status) < 400).length;
        t.step(
          `${p.name} is wired into this checkout`,
          mine.length ? `${p.host} — ${answered} of ${mine.length} request(s) answered OK` : p.host,
          mine.length ? answered > 0 : null
        );
      }
      if (providers.named.length) t.step('Offered by name, nothing loaded yet', providers.named.join(', '), null);
      if (providers.offline.length) t.step('Offline payment methods offered', providers.offline.join(', '), null);

      // Which credentials this checkout is running on. A shop that names itself
      // staging or dev is expected to be on test keys; anywhere else, test keys
      // mean the checkout cannot take a real payment.
      const nonProd = isNonProductionHost(new URL(sig.url).hostname);
      if (sig.liveMode.length) t.ok('Checked which gateway credentials the page uses', `live: ${sig.liveMode.join(', ')}`);
      if (sig.testMode.length) {
        t.step(
          'Checked which gateway credentials the page uses',
          `TEST credentials: ${sig.testMode.join(', ')}${nonProd ? ' — expected, this host names itself as non-production' : ''}`,
          nonProd ? null : false
        );
        t.find({
          label: nonProd ? 'Gateway is in test mode (expected on this host)' : 'Gateway is in TEST mode on a production-looking domain',
          url: sig.url,
          status: sig.testMode.join(', '),
          detail: nonProd
            ? 'Test credentials are the right answer on a staging or development host — noted so the row is not mistaken for a live check'
            : 'The card form works and the checkout looks healthy, but no real money can be taken with these credentials',
        });
      }
      if (!sig.testMode.length && !sig.liveMode.length) {
        t.step('Looked for the gateway credentials the page uses', 'neither test nor live keys are visible in the markup — many gateways keep them server-side', null);
      }

      // What the providers' own requests came back with. This is the closest a
      // read-only test gets to "is the gateway working" — the shopper's card
      // form is served by these requests.
      const dead = hits.filter(isGatewayDown);
      const shaky = hits.filter((h) => !isGatewayDown(h) && hitNotOk(h));

      // One line per provider, not per request: a single gateway fires a dozen
      // calls of its own, and listing each would bury everything around it. The
      // ones that went wrong are named individually underneath.
      for (const name of new Set(hits.map((h) => h.provider))) {
        const mine = hits.filter((h) => h.provider === name);
        const bad = mine.filter(hitNotOk);
        t.find({
          label: name,
          url: mine[0].url,
          status: bad.length ? `${bad.length} of ${mine.length} request(s) not OK` : `${mine.length} request(s), all OK`,
          detail: bad.length ? '' : 'the provider answered on this page',
        });
        for (const h of bad.slice(0, 6)) {
          t.find({
            label: `${name} request`,
            url: h.url,
            status: h.status === 'failed' ? 'FAILED' : `HTTP ${h.status}`,
            detail: h.error,
          });
        }
      }
      // Most of this list is not a defect — it is the gateway's own traffic —
      // so the default "What was wrong" heading would misread it.
      if (hits.length) t.findingsAs('What the payment step showed');
      await t.shot(page, sig.blockSel ? page.locator(sig.blockSel).first() : null);

      const names = [...providers.loaded.map((p) => p.name), ...providers.named];
      const summary = [
        names.length ? names.join(', ') : null,
        sig.cardSel ? 'card fields present' : null,
        providers.offline.length ? `offline: ${providers.offline.join(', ')}` : null,
      ]
        .filter(Boolean)
        .join('; ');

      // Ahead of the reachability verdict: a gateway answering perfectly on test
      // credentials is the worse outcome of the two, because nothing about the
      // shop looks wrong while it takes no money.
      if (sig.testMode.length && !nonProd) {
        t.fix(`This checkout is running ${sig.testMode.join(' and ')} on ${new URL(sig.url).hostname}, which is not a staging or dev hostname. Card details will be accepted and no money will be taken. Swap the gateway to live credentials — and if this host really is a test copy, that is worth knowing too, since the domain does not say so.`);
        return t.fail(
          `Gateway is in TEST mode on ${new URL(sig.url).hostname} (${sig.testMode.join(', ')})` +
            (summary ? ` — offered: ${summary}` : '')
        );
      }
      if (dead.length) {
        const d = dead[0];
        t.bad(`${d.provider} request`, hitLabel(d));
        t.fix(`${d.provider} is not answering on this checkout (${hitLabel(d)}). A shopper reaching the payment step hits the same thing, so check the provider's status page and this shop's gateway credentials.`);
        return t.fail(`${d.provider} unreachable from the checkout${summary ? ` (offered: ${summary})` : ''}`);
      }
      if (shaky.length) {
        // Not proof of breakage — an idle probe gets turned away, and a
        // provider iframe torn down by the page reads the same way — but wrong
        // or expired gateway credentials look exactly like this too, and that
        // would stop every payment. Reported, not failed.
        t.bad(
          `${shaky.length} provider request(s) did not come back cleanly`,
          shaky.map((h) => `${h.provider} ${hitLabel(h)}`).join(', ')
        );
        t.fix('Worth an eye: a payment provider request on this page was refused or blocked. That can be an idle probe being turned away — this test submits nothing — or it can be wrong or expired gateway credentials. Put one test order through by hand to tell the two apart.');
      }
      if (!names.length && !sig.cardSel && !providers.offline.length) {
        t.step('Looked for payment providers on this page', 'none recognised — the payment step is normally behind the address and delivery steps, which this test does not fill in', null);
        t.fix('Nothing to act on by itself: the tester stops at the first checkout screen and does not submit personal details, so a shop that only shows payment on a later step looks like this. Check by hand, or add a custom test case for the payment step URL.');
        return t.skip(`No payment provider visible on the first checkout screen (${sig.url})`);
      }
      return t.pass(
        `Payment step on ${sig.url}: ${summary}` +
          (providers.loaded.length ? ` — ${providers.loaded.length} provider(s) wired in` : '') +
          (sig.liveMode.length ? `; live credentials (${sig.liveMode.join(', ')})` : '') +
          (sig.testMode.length ? `; test credentials, expected on this host (${sig.testMode.join(', ')})` : '') +
          (shaky.length ? `; ${shaky.length} provider request(s) refused or blocked` : '')
      );
    }

    t.bad(`Tried ${urls.length} checkout path(s)`, 'none produced a checkout page to inspect');
    await t.shot(page);
    t.fix('The payment step could not be reached because the checkout could not be. Fix that first — see the checkout test above.');
    return t.skip('No reachable checkout page, so the payment gateway could not be checked');
  } finally {
    page.off('response', onResponse);
    page.off('requestfailed', onFailed);
    await page.close().catch(() => {});
  }
}

const NEWSLETTER_ADDRESS = 'qa-test@example.com';

async function testNewsletter(context, { start }) {
  const t = new Trace('Newsletter subscription');
  const page = await context.newPage();
  try {
    await page.goto(start.toString(), { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1000);
    // Same reason as the add-to-cart test: a cookie wall or pop-up over the
    // page makes the submit button unclickable and the result meaningless.
    await dismissOverlays(page);
    t.on(page).ok('Opened the entry page and cleared any consent overlay', start.toString());

    const scopeSels = ['.block_newsletter', '#newsletter', '[class*=newsletter]', 'form[action*=newsletter]'];
    let scope = null;
    let scopeSel = '';
    for (const s of scopeSels) {
      const el = page.locator(s).first();
      if (await el.count().catch(() => 0)) {
        scope = el;
        scopeSel = s;
        break;
      }
    }
    if (!scope) {
      t.bad('Looked for a newsletter block', `none of ${scopeSels.join(', ')} matched`);
      await t.shot(page);
      return t.skip('No newsletter form detected');
    }
    t.ok('Found the newsletter block', scopeSel);

    await scope.scrollIntoViewIfNeeded().catch(() => {});
    const email = scope.locator('input[type=email], input[name=email], input[name*=email i]').first();
    if (!(await email.count().catch(() => 0))) {
      t.bad('Looked for an email input inside the block', 'no input[type=email] or email-named field');
      await t.element('Newsletter block markup', scope);
      await t.shot(page, scope);
      t.fix('The block has no email field the tester recognises — check the input\'s type and name attributes.');
      return t.skip('Newsletter block found but no email input');
    }
    const emailInfo = await t.element('Email field', email);
    t.ok('Filled the email field', `${NEWSLETTER_ADDRESS}${emailInfo && emailInfo.path ? ` into ${emailInfo.path}` : ''}`);
    await email.fill(NEWSLETTER_ADDRESS).catch(() => {});

    // From here on, record what the form actually puts on the wire. "Nothing
    // happened" is nearly always either a request that never fired or one that
    // came back 500 — and neither is visible on the page.
    const net = watchNetwork(page);

    const submit = scope
      .locator('button[type=submit], input[type=submit], [name*=submitNewsletter], button:has-text("Subscribe"), button:has-text("Sign up")')
      .first();
    const hasSubmit = await submit.count().catch(() => 0);
    if (hasSubmit) {
      const btn = await t.element('Submit button', submit);
      t.ok('Clicked the subscribe button', btn && btn.text ? `"${btn.text}"` : '');
      await submit.click({ timeout: 6000 }).catch((err) => {
        t.bad('Clicked the subscribe button', `the click did not land: ${err.message}`);
      });
    } else {
      t.step('No submit button in the block — pressed Enter in the email field instead', '', null);
      await email.press('Enter').catch(() => {});
    }
    await page.waitForTimeout(2500);
    t.step('Waited 2.5s for the site to respond', '', null);
    await t.network(net);

    const res = await page.evaluate(() => {
      const body = document.body.innerText || '';
      const t = body.toLowerCase();
      const responded = /(subscri|thank you|signed up|successfully|invalid|already|has been added)/i.test(t);
      const alertEl = document.querySelector('.alert, [class*=notification], .newsletter-message, .js-newsletter');
      // Any short visible message near the form, whatever it says. Reporting
      // the site's own words beats reporting that we recognised none of them.
      let visibleMessage = '';
      for (const el of document.querySelectorAll('[role=alert], .alert, [class*=message], [class*=notice], [class*=error], [class*=success]')) {
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        const text = (el.innerText || '').replace(/\s+/g, ' ').trim();
        if (text && text.length <= 200) {
          visibleMessage = text;
          break;
        }
      }
      return {
        responded,
        hasAlert: !!alertEl,
        visibleMessage,
        url: location.href,
        hasCaptcha: !!document.querySelector('.g-recaptcha, [class*=captcha], iframe[src*=recaptcha], iframe[src*=hcaptcha], iframe[src*=turnstile]'),
      };
    });

    // Reading the outcome, in order of how conclusive the signal is.
    const visible = res.visibleMessage || '';
    const captchaOnPage = /captcha/i.test(visible);
    // The site's own words about the subscription — "thank you", "already
    // subscribed", "enter a valid email". Any of these means the form was
    // processed, whatever else happened on the page.
    const realAnswer =
      !captchaOnPage &&
      /(thank you|signed up|success|subscri|already|exists|has been added|valid email)/i.test(visible);
    const captchaRefusal = (t.requests || []).find((r) => /captcha/i.test(r.body || ''));

    // 1. The site's own server rejected the submit. Settles it whatever the page
    //    says — and has to come before the text checks below, since those match
    //    "subscri" anywhere in the body and a button reading "Subscribe"
    //    satisfies that without the site having answered at all.
    const serverError = (t.requests || []).find((r) => r.status >= 400);
    if (serverError) {
      t.bad(`The subscribe request to ${serverError.url} failed`, `HTTP ${serverError.status}`);
      await t.shot(page, scope);
      t.fix(`The form submitted correctly — the server rejected it with HTTP ${serverError.status}. Fix that endpoint; there is nothing wrong with the form itself.`);
      return t.fail(`Newsletter submitted but the server returned HTTP ${serverError.status}`);
    }

    // 2. The site answered in its own words. This outranks any CAPTCHA chatter
    //    in the network log: "This email address already exists" means the
    //    address was looked up and judged, so the form plainly works. Ranking
    //    the CAPTCHA signal above this reported a working newsletter as
    //    unverifiable — which is exactly what the evidence screenshot showed.
    if (realAnswer) {
      t.ok('Read the page back', `the site said "${visible}"`);
      return t.pass(`Newsletter form works — the site answered: "${visible}"`);
    }

    // 3. A CAPTCHA refused the automated submit. The form is working as
    //    designed, so this is a skip rather than a fault — the same rule the
    //    add-to-cart test follows when a shop enforces its own requirements.
    if (captchaOnPage || captchaRefusal) {
      const said = captchaOnPage
        ? visible
        : (captchaRefusal.body.match(/"msg"\s*:\s*"([^"]+)"/) || [])[1] || 'CAPTCHA check failed';
      t.bad('Read the response', `the form rejected the submission: "${said}"`);
      await t.shot(page, scope);
      t.fix('The form is protected by a CAPTCHA, which refused this automated submit — so nothing here says the newsletter is broken for real visitors. To test it end to end, allowlist the tester or use a CAPTCHA test key on staging.');
      return t.skip(
        `Newsletter form is behind a CAPTCHA, which rejected the automated submit ("${said}") — ` +
          `the form itself could not be verified`
      );
    }

    // 4. Something responded, but not in words we recognise.
    if (res.hasAlert || res.responded) {
      t.ok('Read the page back', visible ? `the site said "${visible}"` : 'the page reads as having responded');
      return t.pass('Newsletter form accepted input and responded');
    }

    t.bad('Read the page back', visible
      ? `the only message on the page was "${visible}", which is not a subscribe confirmation`
      : 'no confirmation, error or validation message anywhere on the page');
    await t.element('Newsletter form markup', scope);
    await t.shot(page, scope);
    // A failed request already returned above, so only these two remain.
    t.fix(
      (t.requests || []).length === 0
        ? 'Submitting fired no request at all. The form\'s submit handler is probably not bound — check for a JS error on the page.'
        : 'The request went through but the site renders no message. Check where the response is meant to be shown, so a visitor knows it worked.'
    );
    return t.fail('Submitted newsletter but no confirmation/error detected');
  } finally {
    await page.close().catch(() => {});
  }
}

async function testContactPage(context, { start, results }) {
  const t = new Trace('Contact page + form');
  const page = await context.newPage();
  try {
    const fromCrawl = crawledLinks(results).filter((u) => /contact/i.test(u));
    const urls = candidateUrls(fromCrawl, start, ['/contact-us', '/contact', '/index.php?controller=contact']);

    for (const u of urls) {
      const resp = await page.goto(u, { waitUntil: 'domcontentloaded' }).catch(() => null);
      if (!resp || !resp.ok()) {
        t.find({ label: 'Contact path not reachable', url: u, status: respStatus(resp) });
        continue;
      }
      const sig = await page.evaluate(() => {
        const hasForm = !!document.querySelector('form');
        const fields = document.querySelectorAll('form input, form textarea, form select').length;
        const hasMsg = !!document.querySelector('textarea, [name*=message i]');
        return { hasForm, fields, hasMsg, url: location.href };
      });
      if (sig.hasForm && sig.fields >= 2 && sig.hasMsg) {
        t.on(page).ok(`Opened ${sig.url}`, `a form with ${sig.fields} field(s) and a message box`);
        return t.pass(`Contact form present (${sig.fields} fields): ${sig.url}`);
      }
      if (sig.hasForm) {
        t.on(page).ok(`Opened ${sig.url}`, `a form is present (${sig.fields} field(s)), though no message box`);
        return t.pass(`Contact page loads with a form: ${sig.url}`);
      }
      t.find({ label: 'Page loads but has no form', url: sig.url });
    }
    t.bad(`Tried ${urls.length} candidate contact URL(s)`, 'none had a form');
    await t.shot(page);
    t.fix('No contact form found. If yours lives at another path, add a custom test case pointing at it.');
    return t.skip('No contact page/form found');
  } finally {
    await page.close().catch(() => {});
  }
}

async function testAccountLogin(context, { start }) {
  const t = new Trace('Login / account page');
  const page = await context.newPage();
  try {
    const urls = [
      new URL('/login', start).toString(),
      new URL('/my-account', start).toString(),
      new URL('/index.php?controller=authentication', start).toString(),
    ];
    for (const u of urls) {
      const resp = await page.goto(u, { waitUntil: 'domcontentloaded' }).catch(() => null);
      if (!resp || !resp.ok()) {
        t.find({ label: 'Login path not reachable', url: u, status: respStatus(resp) });
        continue;
      }
      const sig = await page.evaluate(() => {
        const email = document.querySelector('input[type=email], input[name=email], input[name*=email i]');
        const pass = document.querySelector('input[type=password]');
        return { hasEmail: !!email, hasPass: !!pass, url: location.href };
      });
      if (sig.hasEmail && sig.hasPass) {
        t.on(page).ok(`Opened ${sig.url}`, 'email and password fields are both present');
        return t.pass(`Login form present: ${sig.url}`);
      }
      if (sig.hasEmail) {
        t.on(page).ok(`Opened ${sig.url}`, 'a sign-in field is present, but no password field');
        return t.pass(`Account page with sign-in field: ${sig.url}`);
      }
      t.find({ label: 'Page loads but has no sign-in fields', url: sig.url });
    }
    t.bad(`Tried ${urls.length} candidate login URL(s)`, 'none had an email or password field');
    await t.shot(page);
    t.fix('No login page found at the usual paths. If yours differs, add a custom test case for it.');
    return t.skip('No login/account page found');
  } finally {
    await page.close().catch(() => {});
  }
}

async function testCookieConsent(context, { start }) {
  const t = new Trace('Cookie consent banner');
  const page = await context.newPage();
  try {
    await page.goto(start.toString(), { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1800);
    t.on(page).step('Opened the entry page and waited 1.8s for a banner to appear', '', null);
    const sels = [
      '#cookieConsent', '.cookie-consent', '[class*=cookie]', '[id*=cookie]',
      '#gdpr', '[class*=gdpr]', '.lgcookieslaw', '.cc-window', '[class*=consent]', '#onetrust-banner-sdk',
    ];
    const found = await page.evaluate((sels) => {
      for (const s of sels) {
        const el = document.querySelector(s);
        if (el && (el.offsetWidth || el.offsetHeight) && /cookie|consent|gdpr|privacy/i.test(el.innerText || '')) {
          return s;
        }
      }
      return null;
    }, sels);
    if (found) {
      t.ok('Found a visible consent banner', found);
      await t.element('Consent banner markup', page.locator(found).first());
      return t.pass(`Cookie/GDPR consent banner present (${found})`);
    }
    t.bad('Looked for a consent banner', `nothing visible matched any of ${sels.length} known selectors`);
    await t.shot(page);
    t.fix('If this site is meant to ask for consent, the banner is not rendering — check the consent script loads and is not blocked.');
    return t.skip('No cookie consent banner detected');
  } finally {
    await page.close().catch(() => {});
  }
}

async function testRobotsSitemap(context, { start }) {
  const t = new Trace('robots.txt & XML sitemap');
  const robots = new URL('/robots.txt', start).toString();
  const r = await checkLink(context, robots);
  t.step(`Fetched ${robots}`, fetchOutcome(r), r.ok);

  let sitemapUrl = new URL('/sitemap.xml', start).toString();
  let declared = false;
  if (r.ok) {
    try {
      const body = await (await context.request.get(robots, { timeout: 10000 })).text();
      t.snippet('robots.txt', body);
      const m = body.match(ROBOTS_SITEMAP_LINE);
      if (m) {
        sitemapUrl = m[1].trim();
        declared = true;
      }
    } catch {}
  }
  t.step(
    declared ? 'Read the Sitemap: line out of robots.txt' : 'robots.txt declares no sitemap — trying /sitemap.xml',
    sitemapUrl,
    null
  );
  const s = await checkLink(context, sitemapUrl);
  t.step(`Fetched ${sitemapUrl}`, fetchOutcome(s), s.ok);

  if (!r.ok) t.find({ label: 'robots.txt', url: robots, status: httpOrError(r.status), detail: r.error || '' });
  if (!s.ok) {
    t.find({
      label: declared ? 'Sitemap declared in robots.txt' : 'Sitemap at the default path',
      url: sitemapUrl,
      status: httpOrError(s.status),
      detail: s.error || '',
    });
  }

  if (r.ok && s.ok) return t.pass(`robots.txt OK, sitemap OK (${sitemapUrl})`);
  if (r.ok && !s.ok) {
    t.fix(declared
      ? `robots.txt points at ${sitemapUrl}, which does not resolve. Either publish it there or correct the Sitemap: line.`
      : `No sitemap at ${sitemapUrl}, and robots.txt does not declare one. Search engines have nothing to crawl from.`);
    return t.fail(`robots.txt OK but sitemap ${s.status || 'unreachable'}`);
  }
  if (!r.ok && s.ok) {
    t.fix(`The sitemap is fine but ${robots} does not resolve — publish a robots.txt that declares it.`);
    return t.fail(`sitemap OK but robots.txt ${r.status || 'unreachable'}`);
  }
  t.fix('Neither robots.txt nor an XML sitemap resolves. Both are cheap to add and both affect how the site is crawled.');
  return t.fail(`robots.txt ${r.status || 'ERR'}, sitemap ${s.status || 'ERR'}`);
}

// Product-card selectors used across common e-commerce platforms
// (PrestaShop, WooCommerce, Shopify, Magento, custom grids).
export const PRODUCT_CARD_SELECTORS = [
  '.product-miniature a[href]',
  '.js-product a[href]',
  'article.product a[href]',
  '.product-container a[href]',
  '.thumbnail-container a[href]',
  '.product-item a[href]',
  '.product-card a[href]',
  'li.product a[href]',
  '.products .product a[href]',
  '[data-product-id] a[href]',
  '.product-thumbnail a[href]',
  'a[href][class*="productcard" i]',
  '[class*="productcard" i] a[href]',
];

const NON_PRODUCT_RE = /\/(category|categories|search|cart|basket|account|login|register|contact|blog|stores?|about|wishlist|compare|brands?|manufacturer|checkout|terms|privacy|delivery|faq)\b/i;

/**
 * Product links on a page whose cards match no known theme's selectors, found
 * by what a product card holds: a link and a price.
 *
 * Measured on hf4you: its cards are `<article class="sdpb-card">` with the name
 * in `a.sdpb-card__name`. Not one of PRODUCT_CARD_SELECTORS matched, on the
 * homepage or a category, so "Product page + Add to cart" read "No product page
 * detected" — and checkout and payment were skipped behind it, having no basket
 * to reach — on a shop with a hundred products and a working Add to Basket.
 *
 * A card is an article, a list item or anything whose class says card, product
 * or item, holding a picture, a same-site link and a price, with few links and
 * little text of its own, so a whole grid is not one — and never inside the
 * header, the menu or the footer. A grid repeats one card, so only a kind of
 * element seen twice or more counts; a lone priced block is a banner. The
 * outermost such element is the card, and its link is the one in its heading
 * if it has one — the image and "More Sizes" links go to the same place or to
 * somewhere else entirely.
 *
 * Run in the page by page.evaluate, so it closes over nothing in this module.
 * Returns absolute URLs.
 */
export function productCardFallback() {
  const doc = document;
  const PRICE = /[£$€]\s?\d/;
  const MAX_LINKS = 8;
  const MAX_TEXT = 600;
  const host = doc.location ? doc.location.hostname : '';
  const sameSite = (a) => {
    try {
      const u = new URL(a.getAttribute('href'), doc.baseURI);
      return (!host || u.hostname === host) && u.pathname.length > 1;
    } catch {
      return false;
    }
  };
  // Site furniture is never a product: a menu item reading "Clearance — up to £100 off" holds a link and a price too.
  const FURNITURE = 'header, nav, footer, [role="navigation"], [role="banner"], [role="contentinfo"]';
  const isCard = (el) => {
    if (el.closest(FURNITURE)) return false;
    if (!PRICE.test(el.textContent || '')) return false;
    if (!el.querySelector('img, picture')) return false;
    if ((el.textContent || '').replace(/\s+/g, ' ').trim().length > MAX_TEXT) return false;
    const links = [...el.querySelectorAll('a[href]')].filter(sameSite);
    return links.length > 0 && links.length <= MAX_LINKS;
  };
  const candidates = [...doc.querySelectorAll('article, li, [class*="card" i], [class*="product" i], [class*="item" i]')].filter(isCard);
  // The outermost card: a card's own price box also holds a price and a link.
  const outer = candidates.filter((el) => !candidates.some((o) => o !== el && o.contains(el)));
  // A grid repeats one card: the same element with the same first class, at least twice. A lone priced block is a banner.
  const kind = (el) => el.tagName + '.' + (String(el.className).trim().split(/\s+/)[0] || '');
  const counts = new Map();
  for (const el of outer) counts.set(kind(el), (counts.get(kind(el)) || 0) + 1);
  const cards = outer.filter((el) => counts.get(kind(el)) >= 2);
  if (!cards.length) return [];
  return cards.map((card) => {
    const links = [...card.querySelectorAll('a[href]')].filter(sameSite);
    const named = links.find((a) => a.closest('h1, h2, h3, h4, h5, h6')) || links.find((a) => /name|title/i.test(String(a.className)));
    return new URL((named || links[0]).getAttribute('href'), doc.baseURI).toString();
  });
}

// Collect likely product URLs by visiting a few listing pages and extracting
// links from product-card containers — far more reliable than URL guessing,
// because product URL formats vary wildly between stores.
async function collectProductCandidates(page, { start, host, results }) {
  const found = new Set();

  // Helper: pull product-card links from whatever page is currently loaded.
  const extractCards = async () => {
    let links = await page.evaluate((selectors) => {
      const out = new Set();
      for (const sel of selectors) {
        document.querySelectorAll(sel).forEach((a) => {
          const href = a.getAttribute('href');
          if (href && !href.startsWith('#') && !/^(mailto:|tel:|javascript:)/i.test(href)) {
            try {
              out.add(new URL(href, document.baseURI).toString());
            } catch {}
          }
        });
        if (out.size) break; // first selector that matches this store wins
      }
      return [...out];
    }, PRODUCT_CARD_SELECTORS);
    // No known theme's markup: a card by what it holds rather than what it is called. Handed to the page as a function,
    // not as source to eval, which a shop's Content-Security-Policy may forbid.
    if (!links.length) links = await page.evaluate(productCardFallback).catch(() => []);
    for (const l of links) {
      try {
        if (new URL(l).hostname === host) found.add(l.split('#')[0]);
      } catch {}
    }
  };

  // 1) Try product cards on the homepage itself.
  try {
    await page.goto(start.toString(), { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1200);
    await extractCards();
  } catch {}

  // 2) Visit a few category/listing pages discovered during the crawl.
  for (const listing of pickListingPages({ host, results }).slice(0, 6)) {
    if (found.size >= 6) break;
    try {
      await page.goto(listing, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1000);
      await extractCards();
    } catch {}
  }

  return [...found];
}

// Crawled links first, then the common fixed paths: at most five, no repeats.
const candidateUrls = (fromCrawl, start, paths) =>
  [...new Set([...fromCrawl, ...paths.map((p) => new URL(p, start).toString())])].slice(0, 5);

async function testCartPage(context, { start, results }) {
  const t = new Trace('Cart page reachable');
  // Any crawled link that looks like a cart, then the common fixed paths.
  const fromCrawl = crawledLinks(results).filter((u) => /cart|basket|panier/i.test(u));
  const tryList = candidateUrls(fromCrawl, start, ['/cart', '/basket', '/index.php?controller=cart']);
  t.step(`Built ${tryList.length} candidate cart URL(s)`,
    fromCrawl.length ? `${fromCrawl.length} came from links the crawl found` : 'none found by the crawl, so only the common paths', null);

  for (const link of tryList) {
    const r = await checkLink(context, link);
    if (r.ok) {
      t.ok(`Fetched ${link}`, `HTTP ${r.status}`);
      return t.pass(`Cart reachable: ${link} (HTTP ${r.status})`);
    }
    t.find({ label: 'Cart path not reachable', url: link, status: httpOrError(r.status), detail: r.error || '' });
  }
  t.bad(`Tried all ${tryList.length} candidate URL(s)`, 'none returned an OK status');
  t.fix('None of the usual cart paths respond. If this shop keeps its basket somewhere else, add a custom test case for that URL.');
  return t.skip('No reachable cart page found (tried common paths)');
}

function buildSummary(results) {
  const pages = results.pages;
  const failedPages = pages.filter((p) => !p.ok);
  const slow = pages.filter((p) => p.loadMs > SLOW_PAGE_MS);
  const totalJsErrors = pages.reduce((n, p) => n + p.jsErrors.length, 0);
  const totalBrokenImg = pages.reduce((n, p) => n + p.brokenImages.length, 0);
  const avgLoad =
    pages.length ? Math.round(pages.reduce((n, p) => n + p.loadMs, 0) / pages.length) : 0;
  const funcPass = results.functionality.filter((f) => f.status === 'pass').length;
  const funcFail = results.functionality.filter((f) => f.status === 'fail').length;
  const funcSkip = results.functionality.filter((f) => f.status === 'skip').length;
  const extBroken = results.externalLinks.filter((l) => !l.ok).length;

  // Undefined rather than 0 when a category never ran, so a trend line shows a
  // gap instead of implying a perfect score.
  const audited = (key) => pages.some((p) => p[key] != null);
  const a11yIssues = audited('a11y') ? pages.reduce((n, p) => n + (p.a11y ? p.a11y.length : 0), 0) : undefined;
  const seoIssues = audited('seo') ? pages.reduce((n, p) => n + (p.seo ? p.seo.length : 0), 0) : undefined;
  const a11yPagesAudited = pages.filter((p) => p.a11y != null).length;

  // Worst observed values — one bad page is what a visitor experiences.
  const lcps = pages.map((p) => p.vitals && p.vitals.lcp).filter((v) => v != null);
  const clss = pages.map((p) => p.vitals && p.vitals.cls).filter((v) => v != null);
  const mobileOverflow = (results.mobile || []).filter((m) => (m.overflowPx || 0) > 0).length;

  return {
    pagesChecked: pages.length,
    failedPages: failedPages.length,
    slowPages: slow.length,
    avgLoadMs: avgLoad,
    jsErrors: totalJsErrors,
    brokenImages: totalBrokenImg,
    externalBroken: extBroken,
    funcPass,
    funcFail,
    funcSkip,
    ...(a11yIssues !== undefined ? { a11yIssues, a11yPagesAudited } : {}),
    ...(seoIssues !== undefined ? { seoIssues } : {}),
    ...(lcps.length ? { lcpMs: Math.max(...lcps) } : {}),
    ...(clss.length ? { cls: +Math.max(...clss).toFixed(3) } : {}),
    ...(results.mobile && results.mobile.length ? { mobilePagesChecked: results.mobile.length, mobileOverflow } : {}),
    ...(results.tls ? { sslDaysLeft: results.tls.daysLeft, sslOk: results.tls.ok } : {}),
    // Deliberately unchanged: overall stays a verdict on whether the site
    // *works*. Accessibility and SEO findings are reported and trended, but a
    // shop with a missing meta description is not "failing".
    overall: failedPages.length === 0 && funcFail === 0 ? 'PASS' : 'ISSUES FOUND',
  };
}
