// Page-level audits layered on top of the crawl: accessibility, SEO/meta,
// Core Web Vitals and a mobile pass — plus the concurrent link checker.
//
// These live apart from lib/tester.js because each one is independent of the
// crawl itself: it is handed a page that is already open, or a list of URLs, and
// reports findings. lib/issues.js turns those findings into atomic issues.
import { createRequire } from 'node:module';
import { VITALS_THRESHOLDS } from './thresholds.js';

const require = createRequire(import.meta.url);
// Injected into the page rather than imported here — axe has to run inside the
// browser, against the real rendered DOM.
const AXE_PATH = require.resolve('axe-core/axe.min.js');

/* ---------------- Accessibility (axe-core) ---------------- */

// WCAG 2.1 A/AA is the level almost every legal requirement points at
// (EN 301 549 in the EU, the ADA's de-facto standard in the US).
// Shared with lib/rulegroups/a11y.js, which reads the same rule set's catalogue.
export const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

// Only these become issues. axe's "minor"/"moderate" findings are real but
// numerous, and burying a missing form label under 200 of them helps nobody —
// they are still counted and reported, just not raised individually.
const REPORTABLE_IMPACTS = new Set(['critical', 'serious']);

// axe is slow relative to everything else here (a second or more per page), so
// a full crawl audits only the first few pages. Templates repeat across a site,
// so the first handful surfaces most distinct violations anyway.
export const A11Y_PAGE_BUDGET = 10;

/**
 * Run axe against an already-loaded page.
 * @returns {Promise<{violations:Array, counts:Object, error:string|null}>}
 *   `violations` is one entry per (rule, element) pair — the granularity
 *   lib/issues.js needs to say which specific problems were fixed.
 */
export async function auditAccessibility(page) {
  try {
    await page.addScriptTag({ path: AXE_PATH });
    const raw = await page.evaluate(
      ([tags]) =>
        window.axe
          .run(document, {
            runOnly: { type: 'tag', values: tags },
            // Screenshots of failing elements would balloon the payload, and
            // the CSS selector is what a developer actually needs.
            resultTypes: ['violations'],
            iframes: false,
          })
          .then((r) => ({
            violations: r.violations.map((v) => ({
              id: v.id,
              impact: v.impact,
              help: v.help,
              helpUrl: v.helpUrl,
              nodes: v.nodes.slice(0, 20).map((n) => ({
                target: Array.isArray(n.target) ? n.target.join(' ') : String(n.target),
                summary: (n.failureSummary || '').replace(/\s+/g, ' ').slice(0, 300),
              })),
              nodeCount: v.nodes.length,
            })),
          }))
          .catch((e) => ({ error: String((e && e.message) || e) })),
      [AXE_TAGS]
    );

    if (raw.error) return { violations: [], counts: emptyImpactCounts(), error: raw.error };

    const counts = emptyImpactCounts();
    const flat = [];
    for (const v of raw.violations) {
      const impact = v.impact || 'minor';
      counts[impact] = (counts[impact] || 0) + v.nodeCount;
      counts.total += v.nodeCount;
      if (!REPORTABLE_IMPACTS.has(v.impact)) continue;
      for (const n of v.nodes) {
        flat.push({
          id: v.id,
          impact: v.impact,
          help: v.help,
          helpUrl: v.helpUrl,
          target: n.target,
          summary: n.summary,
        });
      }
    }
    return { violations: flat, counts, error: null };
  } catch (err) {
    // A CSP that blocks injected scripts is the usual cause. Report it rather
    // than letting it fail the whole page.
    return { violations: [], counts: emptyImpactCounts(), error: err.message };
  }
}

const emptyImpactCounts = () => ({ critical: 0, serious: 0, moderate: 0, minor: 0, total: 0 });

/* ---------------- SEO / meta ---------------- */

// Evaluated inside the page because it needs the rendered DOM — plenty of shops
// set their title and canonical from JavaScript.
export async function auditSeo(page) {
  return page
    .evaluate(() => {
      const findings = [];
      const add = (id, detail, value = '') => findings.push({ id, detail, value });
      const text = (el) => (el ? (el.textContent || '').replace(/\s+/g, ' ').trim() : '');

      const title = text(document.querySelector('title'));
      if (!title) add('missing-title', 'Page has no <title>');
      else if (title.length < 10) add('short-title', `Title is only ${title.length} characters: "${title}"`, title);
      else if (title.length > 60) add('long-title', `Title is ${title.length} characters — search results truncate around 60`, title);

      const descEl = document.querySelector('meta[name="description" i]');
      const desc = descEl ? (descEl.getAttribute('content') || '').trim() : null;
      if (desc === null) add('missing-meta-description', 'Page has no meta description');
      else if (!desc) add('empty-meta-description', 'Meta description is present but empty');
      else if (desc.length > 160) add('long-meta-description', `Meta description is ${desc.length} characters — truncated around 160`);

      const h1s = [...document.querySelectorAll('h1')].map(text).filter(Boolean);
      if (!h1s.length) add('missing-h1', 'Page has no <h1> heading');
      else if (h1s.length > 1) add('multiple-h1', `Page has ${h1s.length} <h1> headings: ${h1s.slice(0, 3).join(' / ')}`);

      const canonicals = [...document.querySelectorAll('link[rel="canonical" i]')];
      const canonical = canonicals[0] || null;
      // www and the bare domain are the same site; a canonical consolidating one onto the other is correct.
      const siteHost = (h) => h.toLowerCase().replace(/^www\./, '');
      const hostOf = (href) => {
        try {
          return new URL(href, location.href).hostname;
        } catch {
          return '';
        }
      };
      const canonicalHref = canonical ? (canonical.getAttribute('href') || '').trim() : '';
      if (!canonical) add('missing-canonical', 'Page has no canonical link');
      else if (!canonicalHref) add('empty-canonical', 'Canonical link has no href');
      else if (hostOf(canonicalHref) && siteHost(hostOf(canonicalHref)) !== siteHost(location.hostname)) {
        add('canonical-other-host', `Canonical points at another host: ${canonicalHref}`, canonicalHref);
      }
      // Two canonicals contradict each other and search engines discard both,
      // so this is worse than the single-tag faults above rather than a variant
      // of them. Usually a template and a plugin each adding one.
      if (canonicals.length > 1) {
        add(
          'multiple-canonical',
          `Page declares ${canonicals.length} canonical links: ` +
            canonicals
              .slice(0, 3)
              .map((c) => (c.getAttribute('href') || '(no href)').trim())
              .join(' / ')
        );
      }

      // The title is written for the search result and the H1 for the reader
      // already on the page. Identical means two chances to describe the page
      // were spent on one phrasing — a notice, not a fault.
      if (title && h1s.length === 1 && h1s[0].toLowerCase() === title.toLowerCase()) {
        add('h1-equals-title', `H1 and title are both "${title}"`, title);
      }

      // Template filler left in a live page. Looked for where it is read: the search result, then the page.
      const LOREM = /\blorem ipsum\b/i;
      const bodyText = document.body ? document.body.innerText || '' : '';
      const placeholderIn = [
        LOREM.test(title) && 'the title',
        desc && LOREM.test(desc) && 'the meta description',
        h1s.some((h) => LOREM.test(h)) && 'the H1',
        LOREM.test(bodyText) && 'the page text',
      ].filter(Boolean);
      if (placeholderIn.length) {
        const where = placeholderIn.length > 1 ? `${placeholderIn.slice(0, -1).join(', ')} and ${placeholderIn.at(-1)}` : placeholderIn[0];
        const at = bodyText.search(LOREM);
        const quote = at < 0 ? '' : `: "${bodyText.slice(at, at + 60).replace(/\s+/g, ' ').trim()}…"`;
        add('placeholder-text', `Placeholder "Lorem ipsum" text in ${where}${quote}`);
      }

      // Missing alt text is distinct from a broken image: the picture loads
      // fine, but a screen reader and a search engine both see nothing.
      const imgs = [...document.querySelectorAll('img')];
      const decorative = (img) => img.getAttribute('role') === 'presentation' || img.getAttribute('aria-hidden') === 'true';
      const noAlt = imgs.filter((img) => !img.hasAttribute('alt') && !decorative(img));
      if (noAlt.length) {
        add(
          'missing-alt',
          `${noAlt.length} of ${imgs.length} image(s) have no alt attribute: ` +
            noAlt.slice(0, 5).map((i) => (i.currentSrc || i.src || '(no src)').split('/').pop()).join(', ')
        );
      }

      // Open Graph checks sat here — og:title and og:image. Removed: Open Graph
      // governs how a link previews when it is shared, not how the page ranks,
      // so it is a social-marketing concern rather than an SEO one and does not
      // belong in an SEO audit. Semrush's Site Audit does not raise it either.
      //
      // Whether the page carries Open Graph markup is still reported in the
      // `markup` summary below, as a description of the page rather than a
      // judgement about it.
      // A missing-viewport check sat here. Removed from the SEO pass: a viewport
      // is a mobile-rendering concern, not a search one, and the mobile pass
      // already reports it as a `Mobile layout` issue (viewport-missing in
      // lib/issues.js). Nothing is lost while the mobile check is on.
      // A missing-twitter-card check sat here. Removed: X falls back to Open
      // Graph when the twitter:* tags are absent, so a page carrying og:title
      // and og:image still previews — twitter:card only chooses between the
      // small and the large card. That is too thin to be worth a row in a
      // client's report when og:title and og:image already cover the case where
      // the preview is genuinely broken.
      //
      // Whether the page carries any twitter:* markup is still reported, in the
      // `markup` summary below. That is a description of the page, not a
      // judgement about it.

      const robots = document.querySelector('meta[name="robots" i]');
      const robotsVal = robots ? (robots.getAttribute('content') || '').toLowerCase() : '';
      if (/noindex/.test(robotsVal)) {
        add('noindex', 'Page is marked noindex — it will not appear in search results', robotsVal);
      }
      // Read separately from noindex: a page can carry either without the other,
      // and they fail in different ways — noindex keeps the page out of the
      // index, nofollow strips the value from every link leaving it.
      if (/\bnofollow\b/.test(robotsVal)) {
        add('meta-nofollow', 'Page is marked nofollow — no link on it passes ranking', robotsVal);
      }

      // Structured data. Only that the block parses and says what it is —
      // whether every property Google wants is present is a much larger
      // question needing a schema vocabulary this does not carry, and the rule
      // text says so rather than implying a full validation.
      const ldBlocks = [...document.querySelectorAll('script[type="application/ld+json"]')];
      const ldFaults = [];
      for (const b of ldBlocks) {
        let parsed;
        try {
          parsed = JSON.parse(b.textContent || '');
        } catch (e) {
          ldFaults.push('does not parse as JSON');
          continue;
        }
        // A @graph wrapper is normal and holds the typed nodes inside it.
        const nodes = Array.isArray(parsed)
          ? parsed
          : parsed && Array.isArray(parsed['@graph'])
            ? parsed['@graph']
            : [parsed];
        for (const n of nodes) {
          if (!n || typeof n !== 'object') {
            ldFaults.push('is not an object');
          } else if (!n['@type']) {
            ldFaults.push('has no @type');
          }
        }
        // @context belongs on the outer document, not on every node inside a
        // @graph, so it is checked once per block.
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && !parsed['@context']) {
          ldFaults.push('has no @context');
        }
      }
      if (ldFaults.length) {
        add(
          'jsonld-invalid',
          `${ldFaults.length} of ${ldBlocks.length} JSON-LD block(s) are unusable: ` +
            [...new Set(ldFaults)].slice(0, 3).join(', ')
        );
      }

      // hreflang. Two faults are visible from inside one page — a code that is
      // not a real one, and a set that never names this page. The third, whether
      // the other end points back, needs every page at once and is raised in
      // lib/issues.js from the alternates recorded below.
      const alts = [...document.querySelectorAll('link[rel="alternate" i][hreflang]')].map((l) => ({
        lang: (l.getAttribute('hreflang') || '').trim(),
        href: (l.getAttribute('href') || '').trim(),
      }));
      if (alts.length) {
        // en, en-GB, zh-Hant-TW, and the x-default catch-all.
        const valid = /^([a-z]{2,3}(-[A-Za-z]{4})?(-([A-Za-z]{2}|\d{3}))?|x-default)$/i;
        const badCodes = alts.filter((a) => !valid.test(a.lang)).map((a) => a.lang || '(empty)');
        const here = location.href.replace(/#.*$/, '').replace(/\/+$/, '');
        const selfNamed = alts.some((a) => {
          try {
            return new URL(a.href, location.href).toString().replace(/#.*$/, '').replace(/\/+$/, '') === here;
          } catch {
            return false;
          }
        });
        const otherHosts = [
          ...new Set(alts.map((a) => hostOf(a.href)).filter((h) => h && siteHost(h) !== siteHost(location.hostname))),
        ];
        const problems = [];
        if (badCodes.length) problems.push(`invalid language code(s): ${[...new Set(badCodes)].slice(0, 3).join(', ')}`);
        if (!selfNamed) {
          problems.push(
            otherHosts.length && otherHosts.length === new Set(alts.map((a) => hostOf(a.href))).size
              ? `every tag points at another host (${otherHosts.slice(0, 2).join(', ')}), never at this page`
              : 'the set never names this page (no self-referencing tag)'
          );
        }
        if (problems.length) add('hreflang-invalid', `hreflang set is unusable — ${problems.join('; ')}`);
      }

      // What markup the page carries, as a plain yes/no. Only presence is read
      // here — whether the JSON-LD is *valid* is a different and much larger
      // question, and answering it needs a schema vocabulary this does not have.
      // Presence alone is what a page's own summary shows, and it is two
      // selectors, so it is answered here rather than left blank.
      const markup = {
        openGraph: !!document.querySelector('meta[property^="og:" i]'),
        twitterCard: !!document.querySelector('meta[name^="twitter:" i]'),
        jsonLd: document.querySelectorAll('script[type="application/ld+json"]').length,
      };

      // The first H1's text comes back as well as the count: two pages sharing
      // an H1 is a duplicate-content signal, and that can only be judged across
      // pages, so the per-page audit has to hand the text up rather than
      // reducing it to a number here. The canonical href travels for the same
      // reason a page's own summary needs it — "canonical for 1 URL" cannot be
      // said from a boolean.
      return {
        findings,
        title,
        description: desc,
        h1: h1s[0] || '',
        h1Count: h1s.length,
        canonical: canonical ? (canonical.getAttribute('href') || '').trim() : null,
        markup,
        imageCount: imgs.length,
        // Absolute, so lib/issues.js can match one page's alternates against
        // another's without re-resolving them against a base it no longer has.
        // Empty array rather than null when a page simply has none: null would
        // be indistinguishable from a crawl that predates this field.
        hreflang: alts.map((a) => {
          let href = a.href;
          try {
            href = new URL(a.href, location.href).toString();
          } catch {}
          return { lang: a.lang, href };
        }),
      };
    })
    .catch((err) => ({
      findings: [],
      title: '',
      description: null,
      h1: '',
      h1Count: 0,
      canonical: null,
      markup: null,
      imageCount: 0,
      hreflang: [],
      error: err.message,
    }));
}

/* ---------------- Core Web Vitals ---------------- */

export { VITALS_THRESHOLDS };

// Must be installed before navigation, so the observers exist in time to see
// the entries they are meant to buffer. Applied once per browser context.
export const VITALS_INIT_SCRIPT = () => {
  window.__stVitals = { lcp: 0, cls: 0, inp: 0, interactions: 0 };
  const watch = (type, handle, extra = {}) => {
    try {
      new PerformanceObserver((list) => list.getEntries().forEach(handle)).observe({
        type,
        buffered: true,
        ...extra,
      });
    } catch {
      /* not supported in this browser — the field stays 0 */
    }
  };
  // LCP fires repeatedly as bigger elements paint; the last one wins.
  watch('largest-contentful-paint', (e) => {
    window.__stVitals.lcp = Math.max(window.__stVitals.lcp, e.startTime);
  });
  // Shifts caused by the user scrolling or typing don't count against CLS.
  watch('layout-shift', (e) => {
    if (!e.hadRecentInput) window.__stVitals.cls += e.value;
  });
  watch(
    'event',
    (e) => {
      window.__stVitals.interactions++;
      window.__stVitals.inp = Math.max(window.__stVitals.inp, e.duration);
    },
    { durationThreshold: 40 }
  );
};

const rate = (metric, value) => {
  const t = VITALS_THRESHOLDS[metric];
  if (value == null || !t) return null;
  return value <= t.good ? 'good' : value <= t.poor ? 'needs-improvement' : 'poor';
};

/**
 * Read the vitals the init script collected.
 * `inp` is null unless something was actually interacted with — reporting 0
 * would claim a perfect score for a measurement never taken.
 */
export async function readVitals(page) {
  const raw = await page
    .evaluate(() => (window.__stVitals ? { ...window.__stVitals } : null))
    .catch(() => null);
  if (!raw) return null;

  const lcp = Math.round(raw.lcp) || null;
  const cls = raw.cls != null ? +raw.cls.toFixed(3) : null;
  const inp = raw.interactions > 0 ? Math.round(raw.inp) : null;
  return {
    lcp,
    cls,
    inp,
    lcpRating: rate('lcp', lcp),
    clsRating: rate('cls', cls),
    inpRating: rate('inp', inp),
  };
}

/* ---------------- Mobile pass ---------------- */

// The classic mobile defect: something on the page is wider than the screen, so
// the whole layout scrolls sideways. Also checks tap-target size, which is the
// other complaint real users have on phones.
export const MOBILE_VIEWPORT = { width: 390, height: 844 };
export const MOBILE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

// Fewer pages than the desktop crawl: this is about catching layout problems,
// which repeat across templates, not about coverage.
export const MOBILE_PAGE_BUDGET = 8;

// What makes two pages the same template. The last path segment is the slug
// that makes a page itself — everything before it names the template, so
// /products/oxblood-sofa and /products/black-sofa are one layout while /about
// is its own. A single-segment path keeps its own name: /cart and /contact are
// top-level pages, not two of a kind.
export function templateKey(url) {
  try {
    const parts = new URL(url).pathname.split('/').filter(Boolean);
    if (!parts.length) return '/';
    if (parts.length === 1) return '/' + parts[0];
    return '/' + parts.slice(0, -1).join('/') + '/*';
  } catch {
    return String(url);
  }
}

/**
 * Which pages the mobile pass should visit, in order.
 *
 * A mobile layout problem belongs to a template rather than to a page: five
 * product pages tell you exactly what one tells you. The crawl order the budget
 * used to be taken from is the home page and the first few links off it, which
 * on most sites is five variations of one layout — so the product page where
 * the real problem lives is never visited. One page per template first, then
 * whatever is left over, so a small site still gets its pages checked.
 */
export function mobileTargets(pages, budget = MOBILE_PAGE_BUDGET) {
  const usable = (pages || []).filter((p) => p && p.ok && p.url);
  const picked = [];
  const seen = new Set();
  for (const p of usable) {
    const key = templateKey(p.url);
    if (seen.has(key)) continue;
    seen.add(key);
    picked.push(p.url);
    if (picked.length >= budget) return picked;
  }
  for (const p of usable) {
    if (picked.length >= budget) break;
    if (!picked.includes(p.url)) picked.push(p.url);
  }
  return picked;
}

/**
 * What is wrong with a viewport tag's `content`, if anything.
 *
 * A viewport tag that exists is not the same as a viewport tag that works. Only
 * asking whether the tag is present passes `content="width=1024"` — which hands
 * a phone the desktop layout zoomed out — and `user-scalable=no`, which stops
 * anyone enlarging text at all. Both are invisible to a presence check and both
 * are exactly what someone enables "Mobile" to find out about.
 *
 * Pure and exported so the rules can be pinned without a browser. `id` becomes
 * part of the issue key, so these strings are an identity: renaming one retires
 * the old issue and raises a new one on every site that has it.
 */
export function parseViewport(content) {
  const out = {};
  for (const part of String(content || '').split(/[,;]/)) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const key = part.slice(0, eq).trim().toLowerCase();
    if (key) out[key] = part.slice(eq + 1).trim().toLowerCase();
  }
  return out;
}

export function viewportProblems(content) {
  const text = String(content || '').trim();
  if (!text) {
    return [{ id: 'viewport-empty', detail: 'The viewport meta tag is empty, so it does nothing' }];
  }

  const v = parseViewport(text);
  const problems = [];

  // `width` decides whether the phone gets the phone layout at all. A number
  // here is the defect in its purest form: the page is laid out for a screen
  // that is not the one it is on, then scaled down to fit.
  const width = v.width;
  if (width && width !== 'device-width') {
    problems.push({
      id: 'viewport-fixed-width',
      detail:
        `Viewport is pinned to width=${width}, so a phone renders the desktop layout and zooms it out ` +
        `— responsive CSS breakpoints never fire`,
    });
  } else if (!width && !('initial-scale' in v)) {
    // `initial-scale=1` on its own does set the layout viewport to the device
    // width in every current browser, so it is not flagged — only a tag that
    // says neither is making no attempt to fit the screen.
    problems.push({
      id: 'viewport-no-device-width',
      detail: `Viewport tag sets neither width=device-width nor initial-scale (content="${text}"), so the page will not fit the screen`,
    });
  }

  // WCAG 2.1 SC 1.4.4 requires text to be enlargeable to 200%. Capping the
  // scale below 2 forbids exactly that, and `user-scalable=no` forbids all of
  // it — a real barrier for anyone who needs to zoom to read a price.
  const blockers = [];
  const scalable = v['user-scalable'];
  if (scalable === 'no' || scalable === '0') blockers.push(`user-scalable=${scalable}`);
  const max = parseFloat(v['maximum-scale']);
  if (Number.isFinite(max) && max < 2) blockers.push(`maximum-scale=${v['maximum-scale']}`);
  if (blockers.length) {
    problems.push({
      id: 'viewport-zoom-disabled',
      detail: `Pinch-zoom is disabled (${blockers.join(', ')}) — WCAG 1.4.4 requires text to be enlargeable to 200%`,
    });
  }

  return problems;
}

export async function auditMobilePage(page) {
  return page
    .evaluate(() => {
      // Judged against the phone's own width, not window.innerWidth. Chromium
      // widens the layout viewport to fit content that overflows — up to four
      // times the device width — so a 430px element on a 390px screen reports
      // innerWidth 430 and an overflow of nothing, which is exactly the defect
      // this check exists to find. Measured: 430px, 700px and 1200px of content
      // all came back as 0px of sideways scroll, and only 3000px (past the 4x
      // ceiling) registered at all. screen.width stays on the device.
      const vw = window.screen.width || window.innerWidth;
      const doc = document.documentElement;
      // A pixel or two is sub-pixel rounding or a stray shadow, not something
      // anyone can scroll to. Below this the page is treated as fitting.
      const OVERFLOW_TOLERANCE = 3;
      const measured = Math.round(doc.scrollWidth - vw);
      const overflowPx = measured > OVERFLOW_TOLERANCE ? measured : 0;

      // A path querySelector can find this element by later, so the issue's
      // screenshot can ring the actual element rather than the page it is on.
      // An id ends the walk; otherwise each step is numbered among its siblings
      // of the same tag, up as far as body — anchoring it there is what stops
      // the path matching a similar-looking element elsewhere on the page.
      const cssPath = (el) => {
        const parts = [];
        for (let n = el; n && n.nodeType === 1 && parts.length < 6; n = n.parentElement) {
          if (n.id) {
            parts.unshift('#' + CSS.escape(n.id));
            return parts.join(' > ');
          }
          if (n === document.body) {
            parts.unshift('body');
            return parts.join(' > ');
          }
          let part = n.tagName.toLowerCase();
          const parent = n.parentElement;
          if (parent) {
            const sameTag = [...parent.children].filter((c) => c.tagName === n.tagName);
            if (sameTag.length > 1) part += ':nth-of-type(' + (sameTag.indexOf(n) + 1) + ')';
          }
          parts.unshift(part);
        }
        return parts.join(' > ');
      };

      // Name the widest offender — "something overflows by 40px" is not
      // actionable, "this <div class=hero> is 430px wide" is.
      let widest = null;
      if (overflowPx > 0) {
        for (const el of document.querySelectorAll('body *')) {
          const r = el.getBoundingClientRect();
          if (r.width <= vw + OVERFLOW_TOLERANCE) continue;
          const st = getComputedStyle(el);
          if (st.position === 'fixed' || st.display === 'none' || st.visibility === 'hidden') continue;
          if (!widest || r.width > widest.width) {
            const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/)[0] : '';
            widest = {
              width: Math.round(r.width),
              // Short and readable: this one is printed in the issue text.
              selector: el.tagName.toLowerCase() + (el.id ? '#' + el.id : cls ? '.' + cls : ''),
              // And an exact path for the screenshot to ring, because a class
              // like .container names half the page.
              path: cssPath(el),
            };
          }
        }
      }

      // 24×24 CSS px is the WCAG 2.2 minimum; Apple and Google both advise more.
      const MIN_TAP = 24;
      const tappable = [...document.querySelectorAll('a[href], button, [role=button], input:not([type=hidden]), select')];
      const tooSmall = [];
      for (const el of tappable) {
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue; // hidden, not small
        if (r.width >= MIN_TAP && r.height >= MIN_TAP) continue;
        const label = (el.innerText || el.getAttribute('aria-label') || el.getAttribute('name') || el.tagName).trim();
        tooSmall.push({
          label: label.replace(/\s+/g, ' ').slice(0, 40),
          w: Math.round(r.width),
          h: Math.round(r.height),
          selector: cssPath(el),
        });
        if (tooSmall.length >= 10) break;
      }

      const viewportMeta = document.querySelector('meta[name="viewport" i]');
      return {
        viewportWidth: vw,
        scrollWidth: Math.round(doc.scrollWidth),
        overflowPx,
        widest,
        tapTargetsTooSmall: tooSmall,
        tappableCount: tappable.length,
        hasViewportMeta: !!viewportMeta,
        viewportContent: viewportMeta ? viewportMeta.getAttribute('content') || '' : '',
      };
    })
    .catch((err) => ({ error: err.message }));
}

/* ---------------- Concurrent link checking ---------------- */

// Link checking is pure HTTP with no browser work, so it is the one part of a
// run that parallelises safely — page timings are unaffected because no page is
// being measured. Kept to a modest concurrency so we don't look like an attack
// to the site being tested.
export const LINK_CONCURRENCY = 8;

/**
 * Check many URLs at once, preserving input order in the result array.
 * @param check  async (url) => result — injected so this stays independent of
 *               how the caller makes requests (Playwright's context, or fetch).
 * @param onResult optional per-result callback, for live progress logging.
 */
export async function checkLinksConcurrently(urls, check, { concurrency = LINK_CONCURRENCY, onResult } = {}) {
  const results = new Array(urls.length);
  let next = 0;

  const worker = async () => {
    while (true) {
      const i = next++;
      if (i >= urls.length) return;
      const result = await check(urls[i]);
      results[i] = result;
      if (onResult) {
        try {
          onResult(result, i);
        } catch {
          /* a logging failure must not abandon the queue */
        }
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, urls.length) }, worker));
  return results;
}
