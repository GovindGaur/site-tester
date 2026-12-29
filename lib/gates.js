// What counts as an entry gate, in one place.
//
// A gate is the thing a site puts in front of itself before it will show you
// anything: a consent banner, a currency or country picker, a newsletter
// pop-up. Four callers need the same answer and must not drift apart —
//
//   lib/screenshot.js   the Compare capture and the measurements taken with it
//   lib/tester.js       the crawl's stored page shot
//   lib/issueshot.js    the live per-issue shot
//   lib/proxy.js        the Compare pane's live frame, where the rule is
//                       injected into the proxied document as script source
//
// — and the last of those is why this is its own module rather than living in
// lib/screenshot.js: proxy.js is pure and testable without a browser, and
// importing screenshot.js would drag Playwright in behind it.
//
// Nothing here is clicked. Clicking a gate answers it, and an answer is a
// cookie that changes how the site renders from then on: pick a currency and
// every price on the page is rewritten. This only affects pixels.

export const HIDE_OVERLAYS = () => {
  const gate = /cookie|consent|gdpr|privacy|currency|country|region|language|newsletter|subscribe|deliver(y|ing) to/i;
  // A class or id is judged on its whole words, camelCase split, so
  // `CookieConsent` and `cookie-banner` still read as gates while a word that
  // merely contains one does not.
  const gateWord = /^(cookies?|consent|gdpr|privacy|currency|country|region|language|newsletter|subscribe)$/;
  const words = (s) =>
    String(s || '')
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(Boolean);
  // The site's own header and menu. Whatever words they contain, they are what
  // the page is, not something in front of it. Measured on hf4you: the sticky
  // header's class is `sdpb-region--header`, and "region" took the logo, the
  // menu and the search box out of every comparison of the site.
  const furnitureWord = /^(header|masthead|navbar|nav|navigation|menu)$/;
  const isFurniture = (el, cls) =>
    el.matches('header, nav, [role="navigation"], [role="banner"]') ||
    !!el.querySelector('header, nav, [role="navigation"], [role="banner"]') ||
    words(cls).some((w) => furnitureWord.test(w)) ||
    words(el.id).some((w) => furnitureWord.test(w));
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  for (const el of document.querySelectorAll('div, section, aside, dialog')) {
    const s = getComputedStyle(el);
    const sticky = s.position === 'sticky';
    const floating = s.position === 'fixed' || sticky || (parseInt(s.zIndex, 10) || 0) > 1000;
    if (!floating) continue;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    const cls = typeof el.className === 'string' ? el.className : '';
    const saysSo = el.getAttribute('role') === 'dialog' || el.getAttribute('aria-modal') === 'true';
    // A sticky element is in the page's flow: it scrolls with the content and
    // covers nothing, so taking it out removes part of the page rather than
    // something in front of it. Only one that says it is a dialog goes.
    // Measured on hf4you: a product page's sticky buying panel — title, price,
    // options, Add to Basket — reads "Free Delivery to your room of choice", and
    // the whole panel vanished from the Design Match capture.
    const named = !sticky && !isFurniture(el, cls) && (words(cls).some((w) => gateWord.test(w)) || words(el.id).some((w) => gateWord.test(w)));
    const worded = !sticky && !isFurniture(el, cls) && gate.test(el.innerText || '');
    if (saysSo || named || worded) el.style.setProperty('display', 'none', 'important');
  }

  // The dimming layer behind a modal. Named backdrop/overlay sometimes, but
  // often not named anything useful — so also catch any fixed element that
  // covers the viewport and is either translucent or has no content of its own.
  // Left in place it greys out the whole screenshot.
  for (const el of document.querySelectorAll('div, span, section')) {
    const s = getComputedStyle(el);
    if (s.position !== 'fixed') continue;
    const r = el.getBoundingClientRect();
    const coversViewport = r.width >= vw * 0.9 && r.height >= vh * 0.9;
    if (!coversViewport) continue;
    const cls = typeof el.className === 'string' ? el.className : '';
    const named = /backdrop|overlay|scrim|mask|modal/i.test(cls);
    const translucent = /rgba\([^)]*0?\.\d+\)/.test(s.backgroundColor) || (parseFloat(s.opacity) || 1) < 1;
    const empty = (el.innerText || '').trim().length === 0;
    if (named || translucent || empty) el.style.setProperty('display', 'none', 'important');
  }

  // Themes lock scrolling while a modal is open, which pins the page wherever
  // the modal left it. Undo the lock — but only an actual lock. This used to
  // force `overflow: visible` and `position: static` on both elements
  // unconditionally, and neither is free: `body { overflow-x: hidden }` is an
  // ordinary way to stop sideways scroll, and forcing it back can widen the
  // document; `body { position: relative }` is the containing block for every
  // absolutely positioned child on the page, and forcing it static moves them.
  // Both would be measured by lib/sections.js as the page's real geometry.
  for (const el of [document.documentElement, document.body]) {
    const s = getComputedStyle(el);
    if (s.overflowY === 'hidden') el.style.setProperty('overflow-y', 'visible', 'important');
    // A fixed body is the scroll lock itself; a relative one is just a layout.
    if (s.position === 'fixed') el.style.setProperty('position', 'static', 'important');
  }
};

// How long the injected copy keeps watching. Gates are raised by script a
// second or two after load, and a page proxied into the Compare pane gets no
// second visit to catch them on — so it re-runs for a while rather than once.
//
// Bounded rather than permanent, because the same rule that takes a currency
// gate down would take down a dialog the *viewer* opened. After this it stops
// and the page is the page.
export const GATE_WATCH_MS = 8000;
const GATE_RETRY_MS = 400;

// The rule as source, for embedding in a document we serve.
//
// `<script>` ends at the first `</` the HTML parser sees, wherever it is — a
// string, a comment, a regex — and there is no escape for it that is also valid
// JavaScript outside a string literal. So rather than mangle the source, this
// refuses to build a script it cannot embed safely. The alternative is silent:
// the element closes early and the rest of the function lands in the document
// as text. A test asserts HIDE_OVERLAYS stays embeddable, so this throwing is a
// thing that happens to whoever edits it, not to whoever runs it.
export function gateScript() {
  const src = String(HIDE_OVERLAYS);
  if (/<\/|<!--/.test(src)) {
    throw new Error('HIDE_OVERLAYS contains a sequence that would end a <script> element early');
  }
  return (
    `<script data-site-tester-gates>(function(){` +
    `var hide=${src};` +
    `function run(){try{hide()}catch(e){}}` +
    `run();` +
    `var stop=Date.now()+${GATE_WATCH_MS};` +
    `var t=setInterval(function(){run();if(Date.now()>stop)clearInterval(t)},${GATE_RETRY_MS});` +
    // Both, because the gate may be in the markup, may be built by a script
    // that runs at DOMContentLoaded, or may wait for the last image.
    `document.addEventListener('DOMContentLoaded',run);` +
    `window.addEventListener('load',run);` +
    `})()</script>`
  );
}
