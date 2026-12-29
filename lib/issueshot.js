// A screenshot of the *thing that is wrong*, not just the page it is on.
//
// The crawl stores one JPEG per problem page, which every issue on that page
// shares. That answers "which page?" but not "which element?" — and for an axe
// violation on a link 20px tall, or a broken image among thirty, the page shot
// is not enough to act on.
//
// So this re-opens the page on demand and rings the offending element in red.
// It is deliberately live rather than captured during the run: storing one shot
// per issue would mean hundreds of JPEGs in every run payload, and most would
// never be looked at. The trade-off is that it shows the page as it is *now* —
// the UI says so, and a page that has since been fixed simply comes back clean.

import { getBrowser, UA } from './screenshot.js';
// One rule for what an entry gate is — see lib/gates.js. Having two copies of
// it meant a modal hidden from one screenshot and left standing in another.
import { HIDE_OVERLAYS } from './gates.js';
// The phone the mobile pass used. Imported rather than restated so the live
// capture and the run that raised the issue always describe the same device —
// a tap target measured at 390px and photographed at 414px would disagree about
// its own numbers.
import { MOBILE_VIEWPORT, MOBILE_UA } from './audits.js';

const VIEWPORT = { width: 1366, height: 900 };
const NAV_TIMEOUT_MS = 30000;
const SETTLE_MS = 1200;
const QUALITY = 62;

/**
 * What to open and what to ring, for one issue.
 *
 * @param {{key:string, type:string, url:string, detail:string}} issue
 * @param {object} results  The run's stored results payload.
 * @returns {{url:string, selector?:string, imageSrc?:string, what:string}|null}
 *   null when the issue has no page to open at all.
 */
export function issueTarget(issue, results) {
  if (!issue || !issue.url) return null;
  const parts = String(issue.key || '').split('|');
  const tail = parts.slice(3).join('|');
  const page = (results.pages || []).find((p) => p.url === issue.url);

  switch (issue.type) {
    case 'Accessibility': {
      // axe hands back a CSS selector for the exact element it failed.
      const v = (page ? page.a11y || [] : []).find((x) => x.id === parts[2] && x.target === tail);
      const selector = v ? v.target : tail;
      return selector ? { url: issue.url, selector, what: `the element axe flagged (${selector})` } : null;
    }
    case 'Broken image':
      // Matched in-page by resolved src: the crawler recorded `currentSrc ||
      // src`, which is what the browser resolved — including an empty src="",
      // which resolves to the page's own URL.
      return { url: issue.url, imageSrc: issue.detail, what: 'the image that failed to load' };
    case 'Mobile layout': {
      // `mobile` puts the capture on a phone, which is the whole point of the
      // finding: shot at desktop width the element is a different size, or is
      // not even the element the layout puts there.
      const m = (results.mobile || []).find((x) => x.url === issue.url);
      const base = { url: issue.url, mobile: true };
      // Key format from lib/issues.js: mobile|url|<kind>[|label].
      if (parts[2] === 'tap') {
        // The label can contain a pipe, so it is the whole tail — and the audit
        // recorded a path back to the element it measured.
        const tap = (m ? m.tapTargetsTooSmall || [] : []).find((t) => t.label === tail);
        return tap && tap.selector
          ? { ...base, selector: tap.selector, what: `the tap target "${tap.label}"` }
          : { ...base, what: 'the page at phone width' };
      }
      // The widest element answers "what is making it scroll sideways?" — it
      // has nothing to say about a missing viewport meta tag, which is a
      // property of the page rather than of anything on it. `path` is the exact
      // one; `selector` is the short form the issue text prints, kept as the
      // fallback for runs recorded before paths were stored.
      const widest = parts[2] === 'overflow' && m ? m.widest : null;
      const selector = widest ? widest.path || widest.selector : '';
      return selector
        ? // Named by its short form, found by its exact one.
          { ...base, selector, what: `the widest element (${widest.selector})` }
        : { ...base, what: 'the page at phone width' };
    }
    case 'Page failed to load':
    case 'Broken external link':
      return { url: issue.url, what: 'what a visitor lands on' };
    case 'Slow load':
    case 'JavaScript error':
    case 'SEO':
    case 'Web Vitals':
      // No single element to point at — the page itself is the evidence.
      return { url: issue.url, what: 'the page' };
    default:
      return null;
  }
}

/**
 * Find the element this issue is about and ring it in red, in a single in-page
 * pass. Written inline rather than serialised through `new Function` — a site
 * with a Content-Security-Policy that forbids `unsafe-eval` refuses to run a
 * reconstructed function, and the whole highlight silently does nothing.
 *
 * @returns {Promise<{tag:string,w:number,h:number,collapsed:boolean,hidden:boolean,
 *   offscreen:boolean,docTop:number,docLeft:number}|null>}
 *   null when the element is no longer on the page.
 */
function markIssueElement(page, { imageSrc = '', selector = '' }) {
  return page
    .evaluate(
      ({ src, sel }) => {
        const mark = (node, filled) => {
          node.style.setProperty('outline', '3px solid #e0245e', 'important');
          node.style.setProperty('outline-offset', '2px', 'important');
          node.style.setProperty('box-shadow', '0 0 0 6px rgba(224,36,94,.28)', 'important');
          node.style.setProperty('visibility', 'visible', 'important');
          if (filled) node.style.setProperty('background', 'rgba(224,36,94,.35)', 'important');
        };

        let el = null;
        if (src) {
          // The crawler recorded `currentSrc || src`, which is what the browser
          // resolved — including an empty src="", which resolves to the page's
          // own URL.
          for (const img of document.querySelectorAll('img')) {
            if ((img.currentSrc || img.src) === src) {
              el = img;
              break;
            }
          }
          // Fall back to any image still failing: the src may have changed
          // since the run, but a broken one is what we came for.
          if (!el) {
            for (const img of document.querySelectorAll('img')) {
              if (img.complete && img.naturalWidth === 0 && (img.currentSrc || img.src)) {
                el = img;
                break;
              }
            }
          }
        } else if (sel) {
          try {
            el = document.querySelector(sel);
          } catch {
            return null; // a selector this browser will not parse
          }
        }
        if (!el) return null;

        // An element inside a closed tab, carousel slide or accordion panel is
        // not rendered at all: it measures 0×0, ignores a resize, and cannot be
        // scrolled to — so a ring round it marks nothing and the shot silently
        // shows the top of the page. Reveal its hidden ancestors first, the way
        // you would in devtools, and say so in the caption. It also answers a
        // real question: a broken image nobody can see is a lower priority than
        // one on the hero.
        let hidden = false;
        for (let n = el; n && n !== document.body; n = n.parentElement) {
          const s = getComputedStyle(n);
          if (s.display === 'none') {
            n.style.setProperty('display', 'block', 'important');
            hidden = true;
          }
          if (s.visibility === 'hidden') {
            n.style.setProperty('visibility', 'visible', 'important');
            hidden = true;
          }
          if ((parseFloat(s.opacity) || 1) === 0) {
            n.style.setProperty('opacity', '1', 'important');
            hidden = true;
          }
          if (s.maxHeight === '0px' || (s.overflow === 'hidden' && n.offsetHeight === 0)) {
            n.style.setProperty('max-height', 'none', 'important');
            n.style.setProperty('height', 'auto', 'important');
            n.style.setProperty('overflow', 'visible', 'important');
            hidden = true;
          }
        }

        // Off-canvas hiding: a carousel slide translated sideways, or a panel
        // parked at top:-9999px. Revealing `display` is not enough — the
        // element ends up at a document position no scroll can reach. Clearing
        // the transform and any negative offsets brings it back into the flow.
        let offscreen = false;
        {
          const probe = el.getBoundingClientRect();
          if (probe.top + window.scrollY < 0 || probe.left + window.scrollX < -probe.width) {
            offscreen = true;
            for (let n = el; n && n !== document.body; n = n.parentElement) {
              const s = getComputedStyle(n);
              if (s.transform && s.transform !== 'none') n.style.setProperty('transform', 'none', 'important');
              if (s.position === 'absolute' || s.position === 'fixed') {
                if (parseFloat(s.top) < 0) n.style.setProperty('top', '0', 'important');
                if (parseFloat(s.left) < 0) n.style.setProperty('left', '0', 'important');
              }
            }
          }
        }

        let r = el.getBoundingClientRect();
        const collapsed = r.width < 12 || r.height < 12;
        if (collapsed) {
          // A broken <img> collapses to 0×0 — most often from src="" — so a
          // ring round it marks nothing. Give it a visible footprint and mark
          // its container too, so the shot shows where in the layout the
          // missing image belongs rather than only which page it is on.
          el.style.setProperty('min-width', '180px', 'important');
          el.style.setProperty('min-height', '180px', 'important');
          if (getComputedStyle(el).display === 'inline') {
            el.style.setProperty('display', 'inline-block', 'important');
          }
          mark(el, true);
          if (el.parentElement) mark(el.parentElement, false);
        } else {
          mark(el, false);
        }

        // Smooth scrolling would still be animating when the screenshot is
        // taken, leaving the marker off-frame.
        document.documentElement.style.setProperty('scroll-behavior', 'auto', 'important');
        // An element wider than the screen has no useful centre: centring it
        // pans the page sideways, so the shot shows its middle with content cut
        // off at both edges and no margin to judge it against — on a phone,
        // where this is the sideways-scroll finding itself, that is the one
        // thing the picture must not hide. `nearest` leaves it where a visitor
        // meets it, running off the side. It also cannot be undone afterwards:
        // on a phone this is a visual-viewport pan, which scrollTo does not
        // move (measured — window.scrollX stays 0 throughout).
        const visibleWidth = (window.visualViewport && window.visualViewport.width) || window.innerWidth;
        el.scrollIntoView({
          block: 'center',
          inline: r.width >= visibleWidth ? 'nearest' : 'center',
          behavior: 'instant',
        });
        r = el.getBoundingClientRect();
        return {
          tag: el.tagName.toLowerCase(),
          w: Math.round(r.width),
          h: Math.round(r.height),
          collapsed,
          hidden,
          // True when it was off-canvas and could *still* not be brought into
          // the document after clearing transforms and negative offsets — so
          // the shot will not show a marker and the caller should say so
          // rather than hand back a picture with nothing on it.
          offscreen: offscreen && r.top + window.scrollY < 0,
          // Absolute position in the document, so the caller can scroll there
          // explicitly. scrollIntoView alone is unreliable: a theme may put the
          // real scrolling on an inner container rather than the window.
          docTop: Math.round(r.top + window.scrollY),
          docLeft: Math.round(r.left + window.scrollX),
        };
      },
      { src: imageSrc, sel: selector }
    )
    .catch(() => null);
}

/**
 * Open `target.url`, hide the overlays, ring the element and return a JPEG.
 * Never throws for a page-level problem: a 404 or a missing element still
 * produces a useful picture, with `found` saying what happened.
 *
 * @returns {Promise<{buffer: Buffer, found: object|null, status: number|null}>}
 */
export async function captureIssueShot(target) {
  const browser = await getBrowser();
  // A mobile finding is re-opened on the phone the mobile pass used: same
  // viewport, same user agent, touch and mobile flags set, because a site can
  // serve a different layout to each. Everything else keeps the desktop
  // viewport the rest of the crawl was measured at.
  const phone = !!target.mobile;
  const viewport = phone ? MOBILE_VIEWPORT : VIEWPORT;
  const context = await browser.newContext({
    viewport,
    ignoreHTTPSErrors: true,
    userAgent: phone ? MOBILE_UA : UA,
    ...(phone ? { deviceScaleFactor: 3, isMobile: true, hasTouch: true } : {}),
  });
  context.setDefaultNavigationTimeout(NAV_TIMEOUT_MS);
  try {
    const page = await context.newPage();
    const resp = await page.goto(target.url, { waitUntil: 'domcontentloaded' }).catch(() => null);
    await page.waitForLoadState('load', { timeout: 12000 }).catch(() => {});
    await page.waitForTimeout(SETTLE_MS);
    await page.evaluate(HIDE_OVERLAYS).catch(() => {});

    const found =
      target.imageSrc || target.selector ? await markIssueElement(page, target) : null;

    if (found) {
      // Put the marker roughly a third down the viewport, so there is context
      // above and below it rather than the element flush against an edge.
      await page
        .evaluate(
          ({ y, h }) => window.scrollTo({ top: Math.max(0, y - Math.round(h / 3)), behavior: 'instant' }),
          { y: found.docTop, h: viewport.height }
        )
        .catch(() => {});
      // Let the scroll settle and the ring paint.
      await page.waitForTimeout(450);
    }
    // `scale: 'css'` on the phone: the context runs at deviceScaleFactor 3 so
    // the page renders the way a phone renders it, but the JPEG that comes back
    // should be the 390px picture rather than a 1170px one.
    const buffer = await page.screenshot({
      type: 'jpeg',
      quality: QUALITY,
      ...(phone ? { scale: 'css' } : {}),
    });
    return { buffer, found, status: resp ? resp.status() : null };
  } finally {
    await context.close().catch(() => {});
  }
}
