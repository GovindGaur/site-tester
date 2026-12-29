// Structured evidence for a functionality test result.
//
// A one-line `detail` is enough to say a test failed. It is not enough to go and
// fix the thing: "1 broken of 70" doesn't say which menu the dead link sits in,
// and "no confirmation detected" doesn't say what the form actually did. So each
// test threads a Trace through its run and records, as it goes:
//
//   steps    — what the tester did, in order, and how each step came out
//   findings — every individual thing that was wrong (not just the first five)
//   html     — the markup it was looking at, with a CSS path to find it again
//   network  — the requests a submitted form made, and what came back
//   shot     — a screenshot of the page as the tester saw it, at the moment it
//              gave up, with the offending element outlined
//   fix      — the one thing to go and check
//
// The dashboard shows all of it in an accordion under the failing row.
//
// Size matters: this whole set travels in the run's stored payload and over the
// live SSE stream, so every list is capped, snippets are truncated, and the
// screenshot is a viewport JPEG rather than a full-page PNG.

import { SLOW_PAGE_MS, SLOW_TTFB_MS, VITALS_THRESHOLDS } from './thresholds.js';

const MAX_STEPS = 40;
const MAX_FINDINGS = 200;
const MAX_SNIPPETS = 6;
const MAX_NETWORK = 10;
const NETWORK_POOL = 40; // watched, before ranking down to MAX_NETWORK
const SNIPPET_CHARS = 1200;
const BODY_CHARS = 300;
const SHOT_QUALITY = 55;

// One line of prose, collapsed and bounded. Everything here is read off the
// *tested* site, so the UI escapes it too — this is only about size.
function clip(s, n) {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n) + '…' : t;
}

// Markup keeps its line breaks (it is shown in a <pre>), but loses the runs of
// blank lines that templating engines leave behind.
function clipCode(s) {
  const t = String(s ?? '').replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').trim();
  return t.length > SNIPPET_CHARS ? t.slice(0, SNIPPET_CHARS) + '\n…' : t;
}

const currentUrl = (page) => {
  try {
    return page.url();
  } catch {
    return '';
  }
};

/**
 * Where an element is and what it looks like: a CSS path you can paste into
 * devtools, its own markup, and whether it was actually on screen.
 * @returns {Promise<{path:string,text:string,html:string,visible:boolean,box:object}|null>}
 */
export function describeElement(locator) {
  return locator
    .evaluate((el) => {
      const cssPath = (node) => {
        const parts = [];
        for (let n = node; n && n.nodeType === 1 && parts.length < 5; n = n.parentElement) {
          if (n.id) {
            parts.unshift(n.tagName.toLowerCase() + '#' + n.id);
            break;
          }
          // className is an SVGAnimatedString on SVG nodes, not a string.
          const raw = typeof n.className === 'string' ? n.className : '';
          const cls = raw
            .trim()
            .split(/\s+/)
            .filter((c) => c && !/(^|-)(active|open|hover|selected|focus|show)$/i.test(c))
            .slice(0, 2);
          parts.unshift(n.tagName.toLowerCase() + (cls.length ? '.' + cls.join('.') : ''));
          if (n.tagName === 'BODY') break;
        }
        return parts.join(' > ');
      };
      const r = el.getBoundingClientRect();
      return {
        path: cssPath(el),
        text: (el.innerText || el.value || el.getAttribute('aria-label') || '').trim(),
        html: el.outerHTML || '',
        visible: r.width > 0 && r.height > 0,
        box: {
          x: Math.round(r.left),
          y: Math.round(r.top),
          w: Math.round(r.width),
          h: Math.round(r.height),
        },
      };
    })
    .catch(() => null);
}

// Paint a red ring round an element for the screenshot, then put its style back.
// Inline styles rather than an injected stylesheet, so nothing survives if the
// revert is skipped because the page navigated away.
async function ring(locator, on) {
  await locator
    .evaluate((el, enable) => {
      if (enable) {
        el.setAttribute('data-st-style', el.getAttribute('style') || '');
        el.style.setProperty('outline', '3px solid #e0245e', 'important');
        el.style.setProperty('outline-offset', '2px', 'important');
        el.style.setProperty('box-shadow', '0 0 0 6px rgba(224,36,94,.28)', 'important');
        return;
      }
      const prev = el.getAttribute('data-st-style');
      if (prev) el.setAttribute('style', prev);
      else el.removeAttribute('style');
      el.removeAttribute('data-st-style');
    }, on)
    .catch(() => {});
}

// Analytics and error-reporting beacons. Every one of these fires a POST on
// almost any interaction, and on a tag-managed site they outnumber the form's
// own request ten to one — which would bury the one line anybody opened this
// to read. Third parties that are *not* on this list stay, because a form
// posting to an email-marketing provider is exactly what we want to show.
const BEACON_HOSTS =
  /(^|\.)(google-analytics\.com|analytics\.google\.com|googletagmanager\.com|doubleclick\.net|facebook\.(com|net)|hotjar\.(com|io)|clarity\.ms|sentry\.io|bat\.bing\.com|ads\.linkedin\.com|analytics\.tiktok\.com|ct\.pinterest\.com|sc-static\.net|cloudflareinsights\.com|newrelic\.com|nr-data\.net|datadoghq\.com)$/i;

function originOf(url) {
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
}

// Conversion pixels served off a host we cannot blanket-block: google.com also
// serves reCAPTCHA, and a captcha rejecting the submit is exactly the sort of
// thing worth reporting, so that one stays.
const BEACON_PATHS = /^\/(measurement|pagead|ads|ccm)\//i;

function isBeacon(url, type) {
  // `ping` is a sendBeacon/<a ping> request — telemetry by definition.
  if (type === 'ping' || type === 'beacon') return true;
  try {
    const u = new URL(url);
    return BEACON_HOSTS.test(u.hostname) || BEACON_PATHS.test(u.pathname);
  } catch {
    return false;
  }
}

/**
 * Record what a form submission actually sent and what came back — the answer
 * to "the form looks fine but nothing happens". Only XHR/fetch traffic and
 * non-GET requests are kept; a page's images and stylesheets are noise here,
 * and so is its analytics chatter.
 *
 * @returns {{stop: () => Promise<Array<object>>}}
 */
export function watchNetwork(page) {
  const pending = [];
  const origin = originOf(currentUrl(page));
  const onResponse = (resp) => {
    // Collected wide, reported narrow: a tag-managed page fires a dozen
    // third-party calls around a form submit, and stopping at MAX_NETWORK here
    // would let them crowd out the one request the form itself made.
    if (pending.length >= NETWORK_POOL) return;
    const req = resp.request();
    const type = req.resourceType();
    const isApi = type === 'xhr' || type === 'fetch';
    if (!isApi && req.method() === 'GET') return;
    if (isBeacon(resp.url(), type)) return;
    pending.push(
      (async () => {
        // Tracking-style query strings run to hundreds of characters and say
        // nothing; the path and the status are what identify the call.
        const entry = { method: req.method(), url: clip(resp.url(), 300), status: resp.status(), type };
        // Only the bodies small enough to read, and only from API calls — a
        // document response would just be 300 characters of <head>.
        if (isApi) {
          const ct = (resp.headers()['content-type'] || '').toLowerCase();
          if (/json|text/.test(ct)) {
            const body = await resp.text().catch(() => '');
            if (body) entry.body = clip(body, BODY_CHARS);
          }
        }
        return entry;
      })()
    );
  };
  page.on('response', onResponse);
  return {
    async stop() {
      page.off('response', onResponse);
      // A response whose body could not be read still contributes its status.
      const settled = await Promise.all(pending.map((p) => p.catch(() => null)));
      const all = settled.filter(Boolean);
      // The site's own endpoint first, then anything that errored, then the
      // rest. Sort is stable, so within a rank they stay in the order they
      // happened — which is how you read a submit sequence.
      const rank = (r) => (originOf(r.url) === origin ? 0 : 2) + (r.status >= 400 ? -1 : 0);
      return all.sort((a, b) => rank(a) - rank(b)).slice(0, MAX_NETWORK);
    },
  };
}

/**
 * The evidence recorder a test threads through its run. Every method returns
 * `this`, so a test can chain, and every one is safe to call on a page that has
 * already navigated or closed — evidence must never be the reason a test throws.
 */
export class Trace {
  /** @param {string} name The test's name, as it is reported. */
  constructor(name, extra = {}) {
    this.name = name;
    this.extra = extra;
    this.steps = [];
    this.findings = [];
    this.snippets = [];
    this.requests = [];
    this.shotData = null;
    this.pageUrl = '';
    this.fixHint = '';
    this.findingsLabel = '';
  }

  /**
   * One thing the tester did. `ok` is true for a step that worked, false for one
   * that did not, and null for a step that is neither — just context.
   */
  step(action, result = '', ok = null) {
    if (this.steps.length < MAX_STEPS) {
      this.steps.push({ n: this.steps.length + 1, action: clip(action, 200), result: clip(result, 300), ok });
    }
    return this;
  }

  ok(action, result = '') {
    return this.step(action, result, true);
  }

  bad(action, result = '') {
    return this.step(action, result, false);
  }

  /**
   * One individual thing that is wrong. Failures are listed in full here rather
   * than summarised into `detail`, so nothing is hidden behind "…and 12 more".
   * @param {{label?:string, url?:string, status?:string|number, detail?:string, where?:string}} f
   */
  find(f) {
    if (this.findings.length < MAX_FINDINGS) {
      this.findings.push({
        label: clip(f.label, 200),
        url: clip(f.url, 500),
        status: f.status == null ? '' : clip(f.status, 40),
        detail: clip(f.detail, 300),
        where: clip(f.where, 200),
      });
    }
    return this;
  }

  /** A block of markup, with an optional CSS path to find it again. */
  snippet(label, code, path = '') {
    const trimmed = clipCode(code);
    if (trimmed && this.snippets.length < MAX_SNIPPETS) {
      this.snippets.push({ label: clip(label, 120), path: clip(path, 200), code: trimmed });
    }
    return this;
  }

  /** The one thing to go and check. Shown at the top of the accordion. */
  fix(text) {
    this.fixHint = clip(text, 400);
    return this;
  }

  /**
   * Rename the findings section. The default — "What was wrong (N)" — is right
   * for a list of defects, but findings are also used for things that are not
   * faults at all: the pages a dead link is linked *from*, or the slowest
   * resources on a page. Calling those "wrong" misreads the list.
   */
  findingsAs(label) {
    this.findingsLabel = clip(label, 80);
    return this;
  }

  /** Note which page the tester was on. Called for you by `shot`. */
  on(pageOrUrl) {
    const url = typeof pageOrUrl === 'string' ? pageOrUrl : currentUrl(pageOrUrl);
    if (url) this.pageUrl = url;
    return this;
  }

  /**
   * Describe an element and keep its markup as a snippet.
   * @returns the description, so the caller can use the path/text in a step.
   */
  async element(label, locator) {
    const info = await describeElement(locator);
    if (info) this.snippet(label, info.html, info.path);
    return info;
  }

  /** Attach the requests a `watchNetwork` recorder collected. */
  async network(watcher) {
    this.requests = await watcher.stop().catch(() => []);
    return this;
  }

  /**
   * Screenshot the page as it stands. Pass a locator to have that element
   * scrolled into view and outlined in red. First call wins: the moment the test
   * gave up is the useful one, and one shot per test is the size budget.
   */
  async shot(page, target = null) {
    this.on(page);
    if (this.shotData) return this;
    if (target) {
      await target.scrollIntoViewIfNeeded().catch(() => {});
      await ring(target, true);
    }
    try {
      const buf = await page.screenshot({ type: 'jpeg', quality: SHOT_QUALITY });
      this.shotData = 'data:image/jpeg;base64,' + buf.toString('base64');
    } catch {
      /* a closed or navigating page is not worth failing a test over */
    }
    if (target) await ring(target, false);
    return this;
  }

  /** The evidence object, or null when nothing was recorded worth showing. */
  evidence() {
    const ev = {};
    if (this.pageUrl) ev.url = this.pageUrl;
    if (this.fixHint) ev.fix = this.fixHint;
    if (this.steps.length) ev.steps = this.steps;
    if (this.findings.length) {
      ev.findings = this.findings;
      if (this.findingsLabel) ev.findingsLabel = this.findingsLabel;
    }
    if (this.snippets.length) ev.html = this.snippets;
    if (this.requests.length) ev.network = this.requests;
    if (this.shotData) ev.shot = this.shotData;
    return Object.keys(ev).length ? ev : null;
  }

  /** Build the result object the runner records. */
  result(status, detail) {
    const evidence = this.evidence();
    return { name: this.name, status, detail, ...this.extra, ...(evidence ? { evidence } : {}) };
  }

  pass(detail) {
    return this.result('pass', detail);
  }

  fail(detail) {
    return this.result('fail', detail);
  }

  skip(detail) {
    return this.result('skip', detail);
  }
}

/**
 * Strip the screenshots out of a stored results payload's functionality
 * evidence, replacing each with a flag. The dashboard fetches the image from
 * its own endpoint on demand, so a run with a dozen failures doesn't put a
 * megabyte of base64 into every JSON response that mentions it.
 */
export function withoutShots(functionality) {
  return (functionality || []).map((f) => {
    if (!f.evidence || !f.evidence.shot) return f;
    const { shot, ...rest } = f.evidence;
    return { ...f, evidence: { ...rest, hasShot: true } };
  });
}

/* ---------------- Evidence for page-level issues ----------------
 *
 * A functionality test records its own evidence as it runs. A page-level
 * finding — a broken image, a slow page, an axe violation — has no test behind
 * it, so its evidence is reconstructed here from what the crawl already stored:
 * the page's status and timings, its performance breakdown, the violation the
 * auditor returned, and the screenshot taken because the page had a problem.
 *
 * Nothing new is measured. This turns data the run already holds into the same
 * shape the accordion renders for a test, so every row in the issue list can be
 * opened and acted on rather than only the functionality ones.
 */

// Last path segment, or the hostname for a bare origin. Exported because the
// Excel report names resources the same way — see lib/report.js.
export function shortUrl(u) {
  try {
    const x = new URL(u);
    return x.pathname.split('/').pop() || x.hostname;
  } catch {
    return u;
  }
}

/**
 * Plain-language explanation of why a page is slow. Shared by the dashboard
 * accordion and the Excel report so the two never describe the same page
 * differently.
 */
export function perfNotes(p) {
  const perf = p.perf;
  if (!perf) return '';
  const t = perf.timing;
  const notes = [];
  if (t && t.ttfb > SLOW_TTFB_MS)
    notes.push(`Slow server response (TTFB ${t.ttfb}ms) — server took a while to send the first byte; check hosting/DB/caching.`);
  if ((perf.totalKB || 0) > 3000)
    notes.push(`Heavy page (${(perf.totalKB / 1000).toFixed(1)} MB across ${perf.requestCount} requests) — optimise/compress large assets.`);
  if ((perf.requestCount || 0) > 100)
    notes.push(`Many requests (${perf.requestCount}) — combine/defer scripts and images.`);
  const bigImg = (perf.largest || []).find((r) => r.type === 'img' && r.kb > 300);
  if (bigImg)
    notes.push(`Large image "${shortUrl(bigImg.url)}" (${bigImg.kb} KB) — resize/compress or use WebP.`);
  if (!notes.length && (p.loadMs || 0) > SLOW_PAGE_MS)
    notes.push(`Load time ${p.loadMs}ms — see slowest/largest resources below.`);
  return notes.join(' ');
}

// How many other findings of the same kind to list as context, and how many
// resources to show for a slow page. Kept small deliberately: the point is the
// one issue the row is about, with just enough around it to spot a pattern —
// and this text is repeated on every sibling issue, so a page with 12 SEO
// findings would otherwise carry the same list a dozen times.
const CONTEXT_ITEMS = 3;
const RESOURCE_ITEMS = 6;
// An axe summary is a paragraph of every condition the rule checks. The first
// couple of sentences say what is wrong; the Deque link carries the rest.
const A11Y_SUMMARY_CHARS = 160;

// Which crawled pages link to a given URL. A dead page's single most useful
// fact is where the link to it lives, and that is not stored — it has to be
// derived by scanning what every page linked to. Built once per request and
// reused across every issue, since it is O(pages × links).
export function buildLinkSources(pages) {
  const sources = new Map();
  for (const p of pages || []) {
    for (const link of p.internalLinks || []) {
      let from = sources.get(link);
      if (!from) sources.set(link, (from = []));
      if (from.length < 10 && !from.includes(p.url)) from.push(p.url);
    }
  }
  return sources;
}

const RESOURCE_LABEL = (r) => `${r.kb ? `${r.kb} KB · ` : ''}${r.type || 'resource'}`;

// A resource row for the findings table: time in the status column, size and
// kind as the label, the URL underneath.
const resourceFinding = (r) => ({ status: `${r.ms}ms`, label: RESOURCE_LABEL(r), url: r.url });

/**
 * Build the accordion evidence for one page-level issue.
 *
 * @param {{key:string, type:string, url:string, detail:string}} issue
 * @param {object} results       The run's stored results payload.
 * @param {Map<string,string[]>} linkSources  From buildLinkSources().
 * @returns {{evidence: object, slot: number, shotKind: 'pages'|'mobile'}|null}
 *   `slot` is the page's index in results.pages (results.mobile when `shotKind`
 *   is 'mobile'), which is how the screenshot is fetched. null when the issue is
 *   not a page-level one, or its page is gone.
 */
export function issueEvidence(issue, results, linkSources = new Map()) {
  const pages = results.pages || [];
  const slot = pages.findIndex((p) => p.url === issue.url);
  const page = slot >= 0 ? pages[slot] : null;

  // The same page as the mobile pass saw it, which is a different rendering
  // with a screenshot of its own — see the shot chosen at the end.
  const mobileSlot = (results.mobile || []).findIndex((m) => m.url === issue.url);
  const mobile = mobileSlot >= 0 ? results.mobile[mobileSlot] : null;

  // Key format is set by lib/issues.js — `type|pageUrl|…`. The tail can itself
  // contain a pipe (an axe target is a CSS selector), so only the first three
  // segments are split off.
  const parts = String(issue.key || '').split('|');
  const tail = parts.slice(3).join('|');

  const t = new Trace(issue.type);
  if (issue.url) t.on(issue.url);

  // Steps say what was done, not where — the accordion prints the URL once at
  // the top from `ev.url`, so repeating it in every step is noise on screen and
  // (across hundreds of issues on a site with long URLs) a lot of payload.
  const loaded = () => {
    if (!page) return;
    t.step(
      'Loaded the page',
      `HTTP ${page.status ?? '?'} in ${page.loadMs}ms` + (page.retried ? ' (needed a second attempt)' : ''),
      !!page.ok
    );
  };

  switch (issue.type) {
    case 'Page failed to load': {
      t.bad('Requested the page', page ? (page.error || `HTTP ${page.status ?? '?'}`) : issue.detail);
      if (page && page.retried) {
        t.step(
          'Tried again 2.5 seconds later',
          page.confirmedFailure ? 'failed the second time too, so this is not a blip' : 'succeeded on the retry',
          !page.confirmedFailure
        );
      }
      const from = linkSources.get(issue.url) || [];
      if (from.length) t.findingsAs('Pages that link to this dead URL');
      for (const src of from) t.find({ label: 'Linked from', url: src });
      const status = page ? page.status : null;
      t.fix(
        status === 404
          ? from.length
            ? `Nothing exists at this URL, but ${from.length} crawled page(s) link to it — fix or remove the link on the page(s) listed above.`
            : 'Nothing exists at this URL. It was reached from the crawl, so something links to it.'
          : status >= 500
            ? `The server returned ${status} twice. This is a server-side fault, not a missing page — check the error log for this URL.`
            : page && page.error
              ? `The navigation itself failed (${page.error}). Usually a timeout, DNS problem or a connection reset.`
              : 'The page did not return an OK status.'
      );
      break;
    }

    case 'Broken image': {
      loaded();
      t.bad('Checked every <img> on the page', 'one failed to load');
      t.findingsAs('The image, and others on the same page');
      t.find({ label: 'This image did not load', url: issue.detail });
      const others = (page ? page.brokenImages || [] : []).filter((i) => i !== issue.detail);
      for (const other of others.slice(0, CONTEXT_ITEMS)) {
        t.find({ label: 'Also broken on this page', url: other });
      }
      t.fix(
        'The <img> tag points at something the server does not return. Fix the path, re-upload the file, or remove the tag. ' +
          'Tracking pixels and 1×1 beacons are already excluded, so this is a real content image.'
      );
      break;
    }

    case 'JavaScript error': {
      loaded();
      t.bad('Watched the console while the page loaded', 'an uncaught error was raised');
      t.snippet('The error', issue.detail);
      const others = (page ? page.jsErrors || [] : []).filter((e) => !String(e).startsWith(issue.detail.slice(0, 60)));
      if (others.length) {
        t.step(`This page raised ${(page.jsErrors || []).length} error(s) in total`, '', null);
        t.findingsAs('Other errors on the same page');
        for (const other of others.slice(0, CONTEXT_ITEMS)) t.find({ label: 'Also on this page', detail: other });
      }
      t.fix(
        'Open this page with devtools on the Console tab and reproduce it. A JS error can stop everything after it running, ' +
          'which is how add-to-cart and form handlers silently die.'
      );
      break;
    }

    case 'Slow load': {
      const perf = page ? page.perf : null;
      const timing = perf ? perf.timing : null;
      t.step('Loaded the page', `${page ? page.loadMs : '?'}ms — over the ${SLOW_PAGE_MS}ms threshold`, false);
      if (timing) {
        t.step('Server sent the first byte (TTFB)', `${timing.ttfb}ms`, timing.ttfb <= SLOW_TTFB_MS);
        t.step('DOM was ready', `${timing.domContentLoaded}ms`, null);
        t.step('Everything finished loading', `${timing.load}ms`, null);
      }
      if (perf) {
        t.step('Page weight', `${perf.totalKB} KB across ${perf.requestCount} requests`, (perf.totalKB || 0) <= 3000);
        t.findingsAs('Slowest resources on this page');
        for (const r of (perf.slowest || []).slice(0, RESOURCE_ITEMS)) t.find(resourceFinding(r));
      }
      t.fix(perfNotes(page || {}) || `The page took ${page ? page.loadMs : '?'}ms to load.`);
      break;
    }

    case 'Accessibility': {
      loaded();
      const v = (page ? page.a11y || [] : []).find((x) => x.id === parts[2] && x.target === tail);
      if (v) {
        t.bad(`axe-core rule "${v.id}" failed`, `${v.impact} — ${v.help}`);
        t.findingsAs("The violation, and the rule's docs");
        t.find({
          status: v.impact,
          label: v.help,
          where: v.target,
          detail: String(v.summary || '').slice(0, A11Y_SUMMARY_CHARS),
        });
        t.find({ label: 'How to fix this rule (Deque docs)', url: v.helpUrl });
        t.fix(`${v.help}. The element is \`${v.target}\` — see the Deque link above for the accepted fixes.`);
      } else {
        t.bad('axe-core found a WCAG 2.1 A/AA violation', issue.detail);
        t.fix('Only serious and critical violations are listed individually; the rest are counted in the summary.');
      }
      break;
    }

    case 'SEO': {
      loaded();
      t.bad(`SEO check "${parts[2] || 'finding'}"`, issue.detail);
      const meta = page ? page.seoMeta : null;
      if (meta) {
        t.step('Title on this page', meta.title ? `"${meta.title}" (${meta.title.length} chars)` : 'none', !!meta.title);
        t.step(
          'Meta description',
          meta.description ? `${meta.description.length} chars` : 'none',
          !!meta.description
        );
        t.step('H1 count', String(meta.h1Count ?? '?'), meta.h1Count === 1);
      }
      const others = (page ? page.seo || [] : []).filter((f) => f.id !== parts[2]);
      if (others.length) t.findingsAs('Other SEO findings on the same page');
      for (const other of others.slice(0, CONTEXT_ITEMS)) {
        t.find({ label: other.id, detail: other.detail });
      }
      // The finding's own text is already written as guidance, so it is the fix.
      t.fix(issue.detail);
      break;
    }

    case 'Web Vitals': {
      loaded();
      const v = page ? page.vitals : null;
      const metric = parts[2];
      t.bad(`Core Web Vital "${metric.toUpperCase()}" is in Google's poor band`, issue.detail);
      if (v) {
        if (v.lcp != null) t.step('Largest Contentful Paint', `${v.lcp}ms (good ≤ ${VITALS_THRESHOLDS.lcp.good}, poor > ${VITALS_THRESHOLDS.lcp.poor})`, v.lcpRating === 'good');
        if (v.cls != null) t.step('Cumulative Layout Shift', `${v.cls} (good ≤ ${VITALS_THRESHOLDS.cls.good}, poor > ${VITALS_THRESHOLDS.cls.poor})`, v.clsRating === 'good');
        if (v.inp != null) t.step('Interaction to Next Paint', `${v.inp}ms (good ≤ ${VITALS_THRESHOLDS.inp.good}, poor > ${VITALS_THRESHOLDS.inp.poor})`, v.inpRating === 'good');
      }
      if (metric === 'lcp' && page && page.perf) {
        // The LCP element is usually the biggest thing above the fold, so the
        // heaviest resources are where to look first.
        t.findingsAs('Heaviest resources — the LCP element is usually among these');
        for (const r of (page.perf.largest || []).slice(0, RESOURCE_ITEMS)) t.find(resourceFinding(r));
      }
      t.fix(
        metric === 'lcp'
          ? 'LCP is when the biggest visible element finishes rendering — usually the hero image. Compress it, serve WebP, preload it, and check the TTFB above.'
          : metric === 'cls'
            ? 'The page moves around while loading. Set width and height on images, and reserve space for banners and embeds so nothing jumps.'
            : 'The page is slow to respond to the first interaction. Long JavaScript tasks are blocking the main thread.'
      );
      break;
    }

    case 'Broken external link': {
      const link = (results.externalLinks || []).find((l) => l.url === issue.url);
      t.bad('Requested the link', link ? (link.error || `HTTP ${link.status ?? '?'}`) : issue.detail);
      const from = (link ? link.foundOn || [] : []).slice(0, 10);
      if (from.length) t.findingsAs('Pages that link to it');
      for (const src of from) t.find({ label: 'Linked from', url: src });
      t.fix(
        'This is a link to another site that no longer works. Update or remove it on the page(s) above — ' +
          'the other site is not yours to fix.'
      );
      break;
    }

    case 'Mobile layout': {
      const m = mobile;
      t.bad('Re-visited the page at phone width', issue.detail);
      if (m) {
        if (m.overflowPx > 0) {
          t.step('Sideways scroll', `${m.overflowPx}px wider than the screen`, false);
          t.findingsAs('What does not fit');
          if (m.widest) t.find({ label: 'Widest element', where: m.widest.selector, detail: `${m.widest.width}px` });
        }
        // Printed whenever it is known, because every viewport finding is an
        // argument about this one string and quoting it saves opening the source.
        if (m.hasViewportMeta === false) {
          t.step('Viewport meta tag', 'not present', false);
        } else if (m.viewportContent) {
          t.step('Viewport meta tag', `content="${m.viewportContent}"`, null);
        }
      }
      t.fix(
        'Either content is wider than a 390px phone screen, or the viewport meta tag is not letting the page ' +
          'fit and scale to it. The fix for almost every site is content="width=device-width, initial-scale=1" ' +
          'with no maximum-scale and no user-scalable=no.'
      );
      break;
    }

    case 'Certificate': {
      const tls = results.tls || {};
      t.bad('Read the certificate the host serves', issue.detail);
      if (tls.subject) t.step('Issued to', tls.subject, null);
      if (tls.issuer) t.step('Issued by', tls.issuer, null);
      if (tls.validTo) t.step('Expires', tls.validTo, (tls.daysLeft ?? 0) > 30);
      t.fix('An expired or untrusted certificate takes the whole site offline for visitors. Renew it before the expiry date above.');
      break;
    }

    default:
      // Functionality failures carry the test's own trace; anything else new
      // gets no accordion rather than a misleading empty one.
      return null;
  }

  const evidence = t.evidence();
  if (!evidence) return null;

  // Which stored screenshot this issue is entitled to. A mobile finding is
  // about the phone rendering and takes the mobile pass's own shot: the desktop
  // crawl's picture of the same URL shows a layout the issue is not about, and
  // a tap target that is 29×18px on a phone looks perfectly big in it.
  // Everything else takes the crawl's page shot. Both are served from an
  // endpoint rather than inlined — see withoutShots().
  const [kind, shotSlot, shot] =
    issue.type === 'Mobile layout'
      ? ['mobile', mobileSlot, mobile && mobile.screenshot]
      : ['pages', slot, page && page.screenshot];
  if (shot) evidence.hasShot = true;
  return { evidence, slot: shot ? shotSlot : -1, shotKind: kind };
}
