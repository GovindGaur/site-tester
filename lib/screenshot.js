// The shared browser and page preparation, used by the Compare view, the
// section comparison, issue screenshots and tests:
//  - getBrowser / withPreparedPage: one Chromium, and a page loaded, settled and
//    cleared of overlays before anything is measured or captured
//  - captureScreenshot: render a URL with Playwright and return a PNG buffer
//    (used when a site blocks iframe embedding).
//  - checkFramable: inspect a URL's headers to decide whether it can be shown
//    in an <iframe> from our origin, or whether we must fall back to a screenshot.
import { chromium } from 'playwright';
// One rule for what an entry gate is, shared with the crawl's shots and with
// the Compare pane's live frame — see lib/gates.js.
import { HIDE_OVERLAYS } from './gates.js';

// A realistic desktop Chrome UA — staging sites and WAFs often block obvious
// bot user-agents, which is why a page can open fine in a browser but fail to
// capture with an automated UA. Shared with lib/sections.js, which measures the
// same page and must therefore be served the same markup.
export const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

// Reuse one headless browser across Compare requests instead of cold-launching
// per request (cold launches are slow and occasionally flaky under load).
//
// Reused, but not kept for ever. It used to live from the first Compare, review
// capture or issue screenshot until the next deploy — a headless Chromium and
// its renderer sitting idle on the server for days, paid for by the minute on a
// host that bills RAM, and a second Chromium beside the one every run launches
// for itself. Now it closes once nothing has used it for BROWSER_IDLE_MS, and
// the next caller launches a fresh one (a second or two, once, on the first
// request after a quiet spell).
//
// "Nothing has used it" means no open context. Every caller opens its own
// context and closes it in a `finally` (withPreparedPage, captureIssueShot), so
// an open context is exactly a capture still in progress, however long it runs
// — a 40-second full-page shot is never closed out from under. The timer is
// re-armed on every getBrowser() too, so the moment between a caller getting
// the browser and opening its context is never long enough to be caught.
export const BROWSER_IDLE_MS = 2 * 60 * 1000;
let _browserPromise = null;
let _idleTimer = null;

function armIdleClose(browser, idleMs = BROWSER_IDLE_MS) {
  clearTimeout(_idleTimer);
  _idleTimer = setTimeout(() => {
    _idleTimer = null;
    if (!browser.isConnected()) return;
    if (browser.contexts().length > 0) {
      armIdleClose(browser, idleMs); // still capturing — look again later
      return;
    }
    // Forget it before closing, so a caller arriving mid-close launches a new
    // one rather than being handed a browser that is shutting down.
    if (_browserPromise && _browserPromise.__browser === browser) _browserPromise = null;
    browser.close().catch(() => {});
  }, idleMs);
  // Never the reason the process (or a test file) stays alive.
  _idleTimer.unref?.();
}

export async function getBrowser({ idleMs = BROWSER_IDLE_MS } = {}) {
  if (!_browserPromise) {
    const launching = chromium.launch({ headless: true });
    _browserPromise = launching;
    launching.catch(() => {
      if (_browserPromise === launching) _browserPromise = null; // let the next call retry a fresh launch
    });
  }
  const launching = _browserPromise;
  const browser = await launching;
  // Which browser this promise gave, so the idle close only ever forgets the
  // promise for the browser it is closing — never a newer launch in progress.
  launching.__browser = browser;
  if (!browser.isConnected()) {
    if (_browserPromise === launching) _browserPromise = null;
    return getBrowser({ idleMs });
  }
  armIdleClose(browser, idleMs);
  return browser;
}

// Best-effort dismissal of cookie-consent banners / overlays so they don't
// cover the page in screenshots or get mistaken for a section. Clicks a common
// "Accept" control, then hides any leftover consent container as a fallback.
//
// Cookie walls are only one kind of entry gate, and this only knows that one —
// everything it matches on says "accept" or "cookie". The rest (currency,
// country, newsletter) is HIDE_OVERLAYS below, which runs after it.
export async function dismissOverlays(page) {
  const selectors = [
    '#onetrust-accept-btn-handler',
    '#accept-cookies',
    '#acceptCookies',
    '#cookie-accept',
    '.cookie-accept',
    '.cookies-accept',
    '.cc-accept',
    '.cc-allow',
    '.js-accept-cookies',
    'button[class*="accept" i]',
    'button[id*="accept" i]',
    '[aria-label*="accept" i]',
  ];
  for (const sel of selectors) {
    try {
      const el = page.locator(sel).first();
      if ((await el.count()) && (await el.isVisible())) {
        await el.click({ timeout: 1500 }).catch(() => {});
        await page.waitForTimeout(300);
      }
    } catch {
      /* best effort */
    }
  }
  const names = [/accept all/i, /accept cookies/i, /allow all/i, /^\s*accept\s*$/i, /^\s*agree\s*$/i, /i agree/i, /got it/i, /allow cookies/i];
  for (const re of names) {
    try {
      const el = page.getByRole('button', { name: re }).first();
      if ((await el.count()) && (await el.isVisible())) {
        await el.click({ timeout: 1500 }).catch(() => {});
        await page.waitForTimeout(300);
        break;
      }
    } catch {
      /* best effort */
    }
  }
  // Fallback: hide leftover consent containers (only fixed/sticky/high-z overlays).
  await page
    .evaluate(() => {
      const sels = [
        '[id*="cookie" i]',
        '[class*="cookie" i]',
        '[id*="consent" i]',
        '[class*="consent" i]',
        '[class*="gdpr" i]',
        '#onetrust-consent-sdk',
        '.ot-sdk-container',
      ];
      for (const s of sels) {
        document.querySelectorAll(s).forEach((el) => {
          const st = getComputedStyle(el);
          const z = parseInt(st.zIndex, 10) || 0;
          if (st.position === 'fixed' || st.position === 'sticky' || z > 1000) {
            el.style.setProperty('display', 'none', 'important');
          }
        });
      }
    })
    .catch(() => {});
}

const clearEntryGates = (page) => page.evaluate(HIDE_OVERLAYS).catch(() => {});

// Open `url`, and if it redirects in a loop, once more with a cookie set.
//
// A fresh context has no cookies, which is exactly what a stuck cache punishes:
// measured, a site's nginx served a cached 301 to itself to every visitor
// without cookies and the real page to anyone with one — so its homepage could
// not be captured at all, while it opened fine in a browser that had been there
// before. Only tried after the loop has already failed the load, so a page
// that opens normally is opened exactly as it always was.
async function gotoPastStuckCache(context, page, url) {
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded' });
  } catch (err) {
    if (!/ERR_TOO_MANY_REDIRECTS/.test(String(err && err.message))) throw err;
    // For the host and its www. twin, since the loop may be on either.
    const { protocol, host } = new URL(url);
    const twin = host.startsWith('www.') ? host.slice(4) : `www.${host}`;
    await context.addCookies(
      [host, twin].map((h) => ({ name: 'site_tester_visit', value: '1', url: `${protocol}//${h}` }))
    );
    await page.goto(url, { waitUntil: 'domcontentloaded' });
  }
}

// Load `url` in a fresh context at the given viewport width, settled and with
// entry gates cleared, then hand the page to `use`. The context is always
// closed afterwards. Shared with lib/sections.js so a screenshot and the
// section measurements are taken of the same rendered page — which is also why
// the gates have to go: whatever is still covering the page gets measured as
// part of it, and a currency modal was compared against a design's hero.
export async function withPreparedPage(url, width, use, { tall = false } = {}) {
  const vw = Math.max(320, Math.min(parseInt(width, 10) || 1440, 3840));
  const browser = await getBrowser();
  const context = await browser.newContext({
    viewport: { width: vw, height: 900 },
    ignoreHTTPSErrors: true,
    userAgent: UA,
  });
  context.setDefaultNavigationTimeout(45000);
  try {
    const page = await context.newPage();
    await gotoPastStuckCache(context, page, url);
    // Before settle(), because settle() walks the page top to bottom and a gate
    // that has locked scrolling stops it walking anywhere.
    await clearEntryGates(page);
    await settle(page, { tall });
    await dismissOverlays(page);
    // And again: most gates are raised by script a second or two after load, so
    // the pass above misses them. This one is the load-bearing one — it is the
    // last thing to run before the page is measured and photographed.
    await clearEntryGates(page);
    await page.waitForTimeout(300);
    // Last of all, once nothing is still moving the page about. A scroll
    // position set while it is settling does not hold: measured mid-settle, a
    // scroll to the top was back at 3281px within 250ms, dragged there by the
    // relayout of content still arriving. Every earlier return to the top is
    // therefore provisional, and this is the one that decides what gets
    // photographed — see returnToTop.
    await returnToTop(page);
    return await use(page);
  } finally {
    await context.close().catch(() => {});
  }
}

/**
 * Wait for the page to be worth photographing.
 *
 * Not for the `load` event, which is what this used to do. Measured on a real
 * shop: `load` took 17.8 of a 20.4 second capture, because it does not fire
 * until every third-party beacon has answered — tag manager, Facebook,
 * doubleclick, Matomo — and not one of them changes a single pixel.
 *
 * What it waits for instead is the page being *in view*. The viewport is grown
 * to the height of the document, so nothing is lazily below the fold and
 * nothing is far enough off screen for the browser to drop what it decoded —
 * and then put back, because a viewport that tall is a way to load a page and
 * not a way to photograph one. See the restore at the end.
 * That is a correctness fix, not a speed one, and the bigger of the two:
 * measured on the same shop's category page, a full-page shot taken the old way
 * had 46 blank blocks where product photographs belong, and 13 taken this way.
 * Waiting longer did not help — the images were all `complete` either way.
 *
 * Then the pictures, then a short network settle for what they do not cover:
 * background images, webfonts, a late block of content. Both capped, because a
 * page that polls analytics never goes quiet on its own.
 *
 * Before any of it, the page is scrolled through — see scrollThrough, which is
 * the difference between photographing a page and photographing its loading
 * state.
 */
async function settle(page, { tall = false } = {}) {
  // First, because everything below measures or photographs whatever this
  // uncovers — and because it has to happen while the viewport is still a
  // screenful, or there is nothing left to scroll.
  await scrollThrough(page);

  // Only for a caller that is going to photograph the whole page. Growing the
  // viewport changes what `innerHeight` means, and lib/sections.js measures
  // against it — a section is "big" relative to a screenful — so a measuring
  // caller keeps the screenful it asked for.
  if (!tall) {
    await waitForImages(page);
    await page.waitForLoadState('networkidle', { timeout: 3000 }).catch(() => {});
    return;
  }

  const size = page.viewportSize() || { width: 1440, height: 900 };
  const grow = async () => {
    const height = await page.evaluate(() => document.body.scrollHeight).catch(() => 0);
    if (!height) return 0;
    await page
      .setViewportSize({ width: size.width, height: Math.min(Math.max(height, 900), MAX_TALL_VIEWPORT) })
      .catch(() => {});
    await waitForImages(page);
    return height;
  };

  const first = await grow();
  await page.waitForLoadState('networkidle', { timeout: 3000 }).catch(() => {});
  // Everything painting can make the document taller. A second look costs
  // almost nothing and keeps the shot from stopping short of the new bottom.
  const second = await page.evaluate(() => document.body.scrollHeight).catch(() => first);
  if (second > first) await grow();

  // Then give the caller back the viewport it asked for. The height above is
  // how the page is *loaded*, not how it should be photographed: `vh`, `vmin`
  // and `vmax` are resolved against the viewport at paint, so a viewport grown
  // to the length of the document silently rewrites every length on the page
  // written in them.
  //
  // Measured on nextdivan.co.uk, whose `#index .homeblocks` has `margin-top:
  // 3vmax`. At a real 1440x900 window vmax is the width, so the rule is 43px.
  // Photographed at 1440x6138 vmax becomes the *height*, so the same rule is
  // 184px — 140px of white space above the promo banner that no visitor will
  // ever see, in a picture whose whole purpose is to be signed off as what the
  // page looks like. Nineteen rules on that one site are written in these
  // units, so it is not a quirk of one margin.
  //
  // Shrinking back does not undo what growing bought: the images were fetched
  // and decoded while the whole document was in view, and they stay loaded —
  // what the tall viewport is for is getting the page *loaded*, and it has by
  // now. `fullPage` still photographs past the viewport, so the shot is whole
  // either way.
  await page.setViewportSize(size).catch(() => {});
  // A resize is a relayout, and the numbers a caller reads — page height above
  // all — have to be the ones that go with the picture it is about to take.
  // Going back through the top is part of that: shrinking the viewport can
  // leave the page scrolled a little way down, and a page that has not fired a
  // scroll event since it was grown is still wearing its stuck header.
  await returnToTop(page);
}

// Walk the page from top to bottom and come back, so anything waiting on a
// scroll has had one.
//
// Reveal-on-scroll is ordinary now: content ships hidden and a scroll handler or
// an IntersectionObserver uncovers it. None of that fires for a page nobody
// scrolls. Measured on a case study page: 7,300px of its 11,752 captured as flat
// #1b1b1b — eight whole sections of copy and photography, gone. Growing the
// viewport to the full document did not recover one of them, because what those
// scripts wait for is the scroll event, not the space. Scrolling recovered all
// eight.
//
// Both ends are bounded: a long page is walked in bigger strides rather than
// more of them, so preparing a page costs about the same whatever its height.
const SCROLL_BUDGET_MS = 6000;
const SCROLL_PAUSE_MS = 220;

async function scrollThrough(page) {
  const deadline = Date.now() + SCROLL_BUDGET_MS;
  const view = await page
    .evaluate(() => ({ doc: document.body.scrollHeight, vh: window.innerHeight }))
    .catch(() => null);
  if (!view || !view.doc || view.doc <= view.vh) return;

  const maxSteps = Math.max(1, Math.floor(SCROLL_BUDGET_MS / SCROLL_PAUSE_MS));
  const step = Math.max(Math.round(view.vh * 0.8), Math.ceil(view.doc / maxSteps));
  for (let y = step; y < view.doc && Date.now() < deadline; y += step) {
    await page.evaluate((to) => window.scrollTo(0, to), y).catch(() => {});
    await page.waitForTimeout(SCROLL_PAUSE_MS);
  }
  // Back to the top, because that is where the page is photographed from.
  await returnToTop(page);
}

// Put the page at the top and make sure it *knows* it is there.
//
// Sticky headers are driven by a scroll listener, and a listener only runs when
// a scroll event fires. Two things in here leave a page whose last scroll event
// said "somewhere down the document": walking it, where the scroll back to the
// top is undone by content still arriving, and growing the viewport, where at
// full document height there is nothing left to scroll so no event fires at
// all. Either way the site is still in its scrolled state when photographed.
//
// Measured on nextdivan.co.uk, whose header sets `.header-stucked` and
// `.stuck-up` and takes both rows out of the flow: photographed that way the
// <header> is 40px tall where a visitor sees 122px, and the space it used to
// occupy is left as a white band above the hero — 82px at phone width, 104 at
// tablet, 113 at desktop. Nothing about it looks like an error in the DOM; it
// just renders as a gap somebody has to be told is not their design.
//
// Away from the top and back rather than straight to 0: a page already
// reporting scrollTop 0 fires no event, and the event is the whole point. Two
// animation frames each side because these handlers are commonly rAF-throttled,
// so a synchronous pair of scrolls collapses into one callback.
//
// Cheap enough to call more than once, and it is: the calls before the page has
// finished settling do not reliably hold, so the one that counts is the last
// one in withPreparedPage. Releasing the state sticks once it takes — measured,
// a released header stayed released over 3.5s of idle and through both gate
// passes — so the repeats cost a frame and never fight each other.
async function returnToTop(page) {
  await page
    .evaluate(async () => {
      const settled = () =>
        new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      window.scrollTo(0, 2);
      await settled();
      window.scrollTo(0, 0);
      await settled();
    })
    .catch(() => {});
  // Long enough for a header that animates its way back to have arrived.
  await page.waitForTimeout(250);
}

// Every image the browser has actually chosen a source for. One left without a
// `currentSrc` is one this page never intends to load at this width — a
// placeholder, or a `srcset` matching nothing — and waiting on it would only
// ever cost the timeout.
const waitForImages = (page) =>
  page
    .waitForFunction(() => [...document.images].every((i) => i.complete || !i.currentSrc), null, {
      timeout: 6000,
    })
    .catch(() => {});

// A viewport this tall is a surface the browser has to allocate, so it is
// bounded. Beyond it a page is still captured whole — `fullPage` scrolls for
// the rest, exactly as it did before any of this.
const MAX_TALL_VIEWPORT = 15000;

export function captureScreenshot({ url, width = 1440, fullPage = true }) {
  return withPreparedPage(url, width, (page) => page.screenshot({ fullPage, type: 'png' }), {
    tall: fullPage,
  });
}

// Decide if `url` may be embedded in an iframe served from a *different* origin
// (our localhost app). X-Frame-Options DENY/SAMEORIGIN or a restrictive CSP
// frame-ancestors directive both block that.
export async function checkFramable(url) {
  const doFetch = () =>
    fetch(url, {
      redirect: 'follow',
      headers: { 'User-Agent': UA },
      signal: AbortSignal.timeout(15000),
    });
  try {
    let resp;
    try {
      resp = await doFetch();
    } catch {
      resp = await doFetch(); // one retry — first hit can be slow/cold
    }
    const xfo = (resp.headers.get('x-frame-options') || '').toLowerCase();
    if (xfo.includes('deny') || xfo.includes('sameorigin')) {
      return { framable: false, reason: `X-Frame-Options: ${xfo.trim()}` };
    }
    const csp = (resp.headers.get('content-security-policy') || '').toLowerCase();
    const fa = csp.match(/frame-ancestors([^;]*)/);
    if (fa) {
      const val = fa[1].trim();
      // Only a *bare* `*` source allows any origin (and so allows our localhost
      // app). A wildcard host like `*.example.com` does NOT — matching on a plain
      // substring would wrongly report those as framable and leave the iframe
      // silently blank instead of falling back to a screenshot.
      const sources = val.split(/\s+/).filter(Boolean);
      const allowsUs =
        sources.includes('*') || sources.some((s) => /^https?:\/\/localhost(:\d+)?$/.test(s));
      if (!allowsUs) {
        return { framable: false, reason: `CSP frame-ancestors: ${val || "'none'"}` };
      }
    }
    return { framable: true, reason: '' };
  } catch (err) {
    // Couldn't verify (timeout, network) — assume framable and let the browser
    // try the iframe; if it's genuinely blocked the user can use the screenshot.
    return { framable: true, reason: `Header check failed, assuming framable: ${err.message}` };
  }
}
