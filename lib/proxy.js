// Serving a reviewed page from our own origin, so it can be framed and used.
//
// Why this exists: a site that sends `X-Frame-Options` or a restrictive CSP
// `frame-ancestors` cannot be put in an iframe by anyone but itself. The review
// page then has nothing live to show and falls back to a screenshot — which
// cannot be clicked. Fetching the HTML ourselves and serving it from here means
// those headers no longer apply, because the document is no longer coming from
// them.
//
// The trick that keeps this small is `<base href>`. With it, every relative URL
// in the document — stylesheets, scripts, images, srcset, fonts — resolves
// against the *real* site and loads directly from it. So there is no URL
// rewriting to get subtly wrong; only the HTML document passes through us, and
// only its links need touching.
//
// Everything here is pure so the security-relevant part — which URLs may be
// fetched at all — is testable without a server.

// The entry-gate rule, as script source to embed in what we serve. Imported
// from lib/gates.js rather than lib/screenshot.js so this module stays pure —
// screenshot.js would bring Playwright in behind it.
import { gateScript } from './gates.js';
import { TRACKING_PARAMS } from './reviews.js';

class InvalidTarget extends Error {}
export { InvalidTarget };

/* ---------------- What may be fetched ---------------- */

/**
 * Resolve the URL a proxy request is asking for, and refuse anything that is
 * not part of the site being reviewed.
 *
 * This is the whole SSRF guard, and it is deliberately the narrowest rule that
 * still allows browsing: the only reachable origins are the review's own and
 * its twins — see siteOrigins(). Without it the endpoint would fetch arbitrary
 * URLs on behalf of anyone holding a share link — including addresses inside
 * the network the server sits in.
 *
 * `raw` may be relative, so a link in the proxied page can be handed back to us
 * as-is. Omitted means the review's own page.
 */
export function resolveTarget(reviewUrl, raw) {
  let base;
  try {
    base = new URL(reviewUrl);
  } catch {
    throw new InvalidTarget('This review has no valid page URL');
  }

  const text = String(raw ?? '').trim();
  let target;
  try {
    target = text ? new URL(text, base) : base;
  } catch {
    throw new InvalidTarget('Not a valid URL');
  }

  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    throw new InvalidTarget('Only http and https pages can be proxied');
  }
  // `origin` compares scheme, host and port together, which is exactly the
  // boundary wanted: a different port, another subdomain or a plain-HTTP
  // version of an https site is a different server and is refused.
  if (!siteOrigins(base.href).has(target.origin)) {
    throw new InvalidTarget('That page is not on the site being reviewed');
  }
  // The fragment is the browser's business and never reaches a server.
  target.hash = '';
  return target;
}

/**
 * The origins that count as the site being reviewed: the review's own, the
 * same host with or without `www.`, and — for a review made over http — the
 * https of either.
 *
 * Because a site is routinely one of those and redirects from the others, and
 * a review made for the wrong one is an easy mistake. Measured: a review of
 * `sofasbysaxon.com`, which redirects every page to `www.sofasbysaxon.com`,
 * refused its own first page as "redirecting off the site".
 *
 * Still the narrowest rule that allows that: every origin here is derived from
 * the review's URL, never from the request, so a share link cannot widen it.
 * Other subdomains, other ports and an https → http downgrade stay refused.
 */
export function siteOrigins(reviewUrl) {
  const base = new URL(reviewUrl);
  const out = new Set([base.origin]);
  const host = base.hostname;
  const hosts = [host];
  // Not for an address — `www.10.0.0.1` names nothing — or a single label.
  if (!/^[\d.]+$/.test(host) && !host.startsWith('[')) {
    const bare = host.startsWith('www.') ? host.slice(4) : host;
    if (bare.includes('.')) hosts.push(host === bare ? `www.${bare}` : bare);
  }
  for (const h of hosts) {
    out.add(`${base.protocol}//${h}${base.port ? `:${base.port}` : ''}`);
    if (base.protocol === 'http:' && !base.port) out.add(`https://${h}`);
  }
  return out;
}

/**
 * Whether a response redirects to the very URL that was asked for. Such a
 * redirect can only repeat unless the request changes — see the review page
 * route, which asks once more with a cookie when it sees one.
 */
export function redirectsToItself(response, target) {
  const location =
    response.status >= 300 && response.status < 400 && response.headers.get('location');
  if (!location) return false;
  try {
    const next = new URL(location, target);
    const asked = new URL(target);
    next.hash = '';
    asked.hash = '';
    return next.href === asked.href;
  } catch {
    return false;
  }
}

// Redirects are followed when fetching, so the response can arrive from
// somewhere else entirely — an open redirect on the site would otherwise become
// a way to reach a third host through us. The landing URL gets the same test.
export const landedOnSameOrigin = (reviewUrl, finalUrl) => {
  try {
    return siteOrigins(reviewUrl).has(new URL(finalUrl).origin);
  } catch {
    return false;
  }
};

/* ---------------- Sites this cannot serve ---------------- */

// Markers of a framework that routes on the client. Those sites cannot be
// proxied at a different path, and the failure is ugly rather than partial:
// their router builds URLs from the *original* site and hands them to
// history.pushState, which the browser refuses because they do not match the
// document's origin. The exception reaches the framework's error boundary and
// replaces the page with "Application error".
//
// Their assets break too — scripts that build paths from location.origin ask
// this server for /_next/static/... and get a 404 — so even with the history
// call made safe the render would be wrong. Better to say so than to show a
// broken page and let somebody sign off on it.
const CLIENT_ROUTED = [
  'self.__next_f',        // Next.js app router
  '__NEXT_DATA__',        // Next.js pages router
  'id="__next"',
  '__NUXT__',             // Nuxt
  '__remixContext',       // Remix
  '__sveltekit_',         // SvelteKit
  'ng-version=',          // Angular
];

export const looksClientRouted = (html) => {
  const s = String(html ?? '');
  return CLIENT_ROUTED.some((marker) => s.includes(marker));
};

// Served instead, in the frame, when the above is true. Inline styles because
// this document is not ours and carries none of the app's CSS.
export function cannotProxyPage({ url, framable = false } = {}) {
  const host = (() => {
    try {
      return new URL(url).host;
    } catch {
      return 'this site';
    }
  })();
  return (
    `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">` +
    `<title>Cannot be browsed live</title></head>` +
    `<body style="margin:0;display:flex;align-items:center;justify-content:center;` +
    `min-height:100vh;background:#f8f6ee;color:#3a104a;` +
    `font:15px/1.6 -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif">` +
    `<div style="max-width:520px;padding:32px;text-align:center">` +
    `<h1 style="margin:0 0 12px;font-size:19px">This page cannot be browsed live</h1>` +
    `<p style="margin:0 0 12px">` +
    `<strong>${escapeHtml(host)}</strong> refuses to be shown in a frame, so it has to be served ` +
    `through Site Tester — and it is built with a framework that routes in the browser, ` +
    `which does not survive being served from a different address.</p>` +
    `<p style="margin:0 0 12px">Switch back to <strong>Comment</strong> to review the captured ` +
    `page, which is complete and accurate.</p>` +
    `<p style="margin:0;color:#6e5c79;font-size:13.5px">To browse it live, allow this tool to ` +
    `frame the site: send <code>Content-Security-Policy: frame-ancestors</code> listing the ` +
    `review tool's address. A review already created keeps the setting it was made under, so ` +
    `create a new one once the header is in place.</p>` +
    `</div></body></html>`
  );
}

/**
 * Served in the frame when the proxy could not get the page at all — the site
 * is down, too slow, redirecting in a loop, or redirecting somewhere else.
 *
 * A page rather than the JSON error the API would normally send, because the
 * only thing that ever reads this response is a reviewer looking at the frame,
 * and `{"error":"Could not load the page: fetch failed"}` told them nothing.
 * `reason` is one of ours, never upstream text, but is escaped all the same.
 */
export function proxyErrorPage({ url, reason }) {
  const host = (() => {
    try {
      return new URL(url).host;
    } catch {
      return 'The site';
    }
  })();
  return (
    `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">` +
    `<title>Could not load this page</title></head>` +
    `<body style="margin:0;display:flex;align-items:center;justify-content:center;` +
    `min-height:100vh;background:#f8f6ee;color:#3a104a;` +
    `font:15px/1.6 -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif">` +
    `<div style="max-width:520px;padding:32px;text-align:center">` +
    `<h1 style="margin:0 0 12px;font-size:19px">This page could not be loaded</h1>` +
    `<p style="margin:0 0 12px"><strong>${escapeHtml(host)}</strong>: ${escapeHtml(reason)}</p>` +
    `<p style="margin:0">Switch back to <strong>Comment</strong> to review the captured page, ` +
    `or try again once the site is answering normally.</p>` +
    `</div></body></html>`
  );
}

const escapeHtml = (s) =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

/* ---------------- What is served back ---------------- */

// Response headers that exist to stop this document being framed, or to
// restrict what it may load. Both are the site's rules for its own origin and
// are meaningless — actively harmful — once we are serving the bytes.
const STRIPPED = [
  'x-frame-options',
  'content-security-policy',
  'content-security-policy-report-only',
  // Ours to decide, and a proxied page must never be cached as if it were the
  // real site.
  'cache-control',
  'etag',
  'last-modified',
  // Never passed through as sent: the site's domain does not match ours, and a
  // cookie it names could be one of the app's. The review route adds them back
  // rescoped to that review's own path — see /api/review/:token/page.
  'set-cookie',
  // We rewrite the body, so any length or encoding from upstream is wrong.
  'content-length',
  'content-encoding',
  'transfer-encoding',
];

export function stripHeaders(headers) {
  const out = {};
  for (const [key, value] of headers) {
    if (!STRIPPED.includes(key.toLowerCase())) out[key] = value;
  }
  return out;
}

// The same directives can be set in the document as well as in the headers, and
// a `<meta http-equiv>` CSP is honoured just as much as the header version.
const META_KILL = /<meta\b[^>]*http-equiv\s*=\s*["']?\s*(content-security-policy|x-frame-options)[^>]*>/gi;

// A `<base>` the site set itself would win over ours if it came first, and
// would point sub-resources somewhere we cannot predict.
const BASE_KILL = /<base\b[^>]*>/gi;

const escapeAttr = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;');

/**
 * Rewrite a proxied HTML document.
 *
 * @param html        the document as fetched
 * @param baseUrl     the URL it was finally fetched from — what relative URLs
 *                    inside it resolve against
 * @param proxyPrefix where a same-origin link should be sent instead, with the
 *                    absolute URL appended encoded (…/page?u=)
 * @param hideGates   also inject the entry-gate rule (lib/gates.js), so a
 *                    currency or consent modal does not stand in front of the
 *                    page. Compare's pane asks for this; a review does not —
 *                    see the note on gateScript() below.
 * @param fetchPrefix where the page's own fetch/XHR/beacon calls to its site
 *                    should go instead, with the absolute URL appended encoded
 *                    (…/xhr?u=). Omitted, they go straight to the site — see
 *                    networkScript() for why a review needs this.
 * @param standIns    give the page stand-in cookie and storage objects where
 *                    the real ones throw, seeded with `{ cookies }` — the
 *                    site's own Cookie header. See standInScript().
 * @param announce    tell the review page which of the site's pages this is,
 *                    as the host-mirroring proxy does. See whereScript().
 * @param siteOrigins every origin that counts as this site — see siteOrigins().
 *                    Links and requests to any of them stay in the proxy.
 *                    Defaults to the page's own.
 */
export function rewriteHtml(
  html,
  { baseUrl, proxyPrefix, fetchPrefix, standIns, announce = false, hideGates = false, siteOrigins: also = [] }
) {
  const origin = new URL(baseUrl).origin;
  const origins = [...new Set([origin, ...also])];
  const head =
    `<base href="${escapeAttr(baseUrl)}">` +
    // Referrer is suppressed for the same reason the direct iframe suppresses
    // it: the site has no business knowing which review is looking at it.
    `<meta name="referrer" content="no-referrer">` +
    // In the head, straight after <base>, so they are in place before any of
    // the site's own scripts run. Stand-ins first: a script that reads
    // document.cookie as it loads would otherwise throw before anything else.
    (standIns ? standInScript(standIns) : '') +
    (fetchPrefix ? networkScript({ origin, origins, fetchPrefix }) : '') +
    (announce ? whereScript() : '');

  let out = String(html).replace(META_KILL, '').replace(BASE_KILL, '');

  // Into <head> if there is one — a <base> only applies to URLs after it, so it
  // has to come before anything that loads. Otherwise the document has no head
  // and the browser will build one from whatever comes first.
  if (/<head\b[^>]*>/i.test(out)) {
    out = out.replace(/<head\b[^>]*>/i, (m) => m + head);
  } else if (/<html\b[^>]*>/i.test(out)) {
    out = out.replace(/<html\b[^>]*>/i, (m) => `${m}<head>${head}</head>`);
  } else {
    out = `<head>${head}</head>` + out;
  }

  // Gates first: it is the one that has to win, and a site whose own script
  // throws on the way past should not take it with it.
  const script = (hideGates ? gateScript() : '') + navigationScript({ origin, origins, proxyPrefix });
  if (/<\/body>/i.test(out)) out = out.replace(/<\/body>/i, script + '</body>');
  else out += script;

  return out;
}

// Injected into the proxied page. Its whole job is to keep navigation inside
// the proxy: a link points at the real site, and letting the frame go there
// directly would hit the framing headers we exist to avoid.
//
// Values are passed in as JSON rather than interpolated into source, so a URL
// containing a quote cannot break out into code.
//
// JSON alone is not quite enough inside a <script> element: JSON.stringify does
// not escape `<`, and a value containing `</script>` would close the element
// early and put the rest of it into the document as markup. Neither value can
// currently hold one — an origin cannot, and the token is shape-checked — but
// the escape costs nothing and does not depend on that staying true.
// Shared with lib/siteproxy.js.
export const embedJson = (value) =>
  JSON.stringify(value)
    .replace(/</g, '\\u003C')
    // Raw line separators are valid JSON but terminate a JavaScript statement.
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');

function navigationScript({ origin, origins = [origin], proxyPrefix }) {
  const config = embedJson({ origin, origins, prefix: proxyPrefix });
  return (
    `<script data-site-tester-proxy>(function(){` +
    `var C=${config};` +
    // A page served from here is at an address its own scripts do not expect,
    // and any pushState/replaceState carrying the original URL throws a
    // SecurityError. Unhandled, that reaches the site's error handling and can
    // replace the whole page. Retried without the URL it is harmless: the
    // history entry is still recorded, only the address bar does not change —
    // which in a review frame nobody is reading anyway.
    `['pushState','replaceState'].forEach(function(k){` +
    `var f=history[k];if(typeof f!=='function')return;` +
    `history[k]=function(s,t,u){try{return f.call(history,s,t,u)}` +
    `catch(e){try{return f.call(history,s,t)}catch(e2){}}}` +
    `});` +
    `function abs(h){try{return new URL(h,document.baseURI).href}catch(e){return null}}` +
    `function mine(u){try{return C.origins.indexOf(new URL(u).origin)>=0}catch(e){return false}}` +
    // Anchored to location.origin, not left relative. `<base href>` points at
    // the real site, so a root-relative path here would resolve against *that*
    // and send the frame to the site's own copy of this path — off the proxy,
    // straight back into the framing headers. location.origin is the origin
    // actually serving this document, which is the proxy.
    // `r` is the page the click came from, which the proxy sends the site as
    // the Referer. The frame itself sends none, and a site that answers a
    // currency or language link by redirecting back to where you were falls
    // back to its home page without one. document.baseURI is the <base>, which
    // is the real URL of this page.
    `function via(u){return location.origin+C.prefix+encodeURIComponent(u)+'&r='+encodeURIComponent(document.baseURI)}` +
    // Capture phase, so a site that stops propagation on its own handlers does
    // not stop us deciding where the click goes.
    `document.addEventListener('click',function(e){` +
    `if(e.defaultPrevented||e.button!==0||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;` +
    `var t=e.target;while(t&&t.nodeType!==1)t=t.parentNode;` +
    `var a=t&&t.closest?t.closest('a[href]'):null;if(!a)return;` +
    `var h=a.getAttribute('href');` +
    `if(!h||h.charAt(0)==='#'||/^(javascript|mailto|tel|sms):/i.test(h))return;` +
    `var u=abs(h);if(!u)return;` +
    // Somewhere else entirely: let it open in a new tab rather than replacing
    // the review with a page we are not proxying.
    `if(!mine(u)){a.target='_blank';a.rel='noopener noreferrer';return}` +
    `e.preventDefault();location.href=via(u)` +
    `},true);` +
    // A search box is a GET form, and is how you reach most of a shop.
    `document.addEventListener('submit',function(e){` +
    `var f=e.target;if(!f||f.nodeType!==1)return;` +
    `var m=(f.getAttribute('method')||'get').toLowerCase();if(m!=='get')return;` +
    `var u=abs(f.getAttribute('action')||'');if(!u||!mine(u))return;` +
    `e.preventDefault();` +
    `var q=new URLSearchParams(new FormData(f)).toString();` +
    `var target=new URL(u);target.search=q?'?'+q:'';` +
    `location.href=via(target.href)` +
    `},true);` +
    `})()</script>`
  );
}

// Injected into the proxied page's head. Sends the page's own background
// requests — fetch, XMLHttpRequest, sendBeacon — through the proxy as well.
//
// `<base href>` points sub-resources at the real site, which is right for an
// image or a stylesheet: the browser loads those cross-origin without asking.
// An XHR is different. Made from this document, which is served from here, a
// request to the real site is cross-origin, and the site sends no CORS headers
// for an origin it has never heard of — so the browser blocks it. Measured: a
// cookie banner's Accept and a currency picker both died on exactly that, as
// "blocked by CORS policy" on their ajax endpoints.
//
// Only requests to the reviewed site's own origin are rerouted; a third-party
// widget calling its own API was never ours to proxy and is left alone.
function networkScript({ origin, origins = [origin], fetchPrefix }) {
  const config = embedJson({ origin, origins, prefix: fetchPrefix });
  return (
    `<script data-site-tester-network>(function(){` +
    `var C=${config};` +
    // The history guard from the navigation script, early. That one runs at
    // the end of the body, and a framework's async bundle can start before the
    // parser gets there: measured, a Next.js router's replaceState threw the
    // SecurityError the guard exists to absorb. Wrapping twice is harmless.
    `['pushState','replaceState'].forEach(function(k){` +
    `var f=history[k];if(typeof f!=='function')return;` +
    `history[k]=function(s,t,u){try{return f.call(history,s,t,u)}` +
    `catch(e){try{return f.call(history,s,t)}catch(e2){}}}` +
    `});` +
    // Resolved against the document's base, which is the real site — so the
    // relative `/module/ajax` a site's script uses comes out on its origin.
    `function api(u){try{var a=new URL(String(u),document.baseURI);` +
    `if(C.origins.indexOf(a.origin)<0)return null;` +
    // Anchored to location.origin for the reason via() is in the navigation
    // script: a root-relative path would resolve against <base> instead.
    `return location.origin+C.prefix+encodeURIComponent(a.href)}catch(e){return null}}` +
    `var F=window.fetch;if(typeof F==='function'){window.fetch=function(i,o){` +
    `try{` +
    // With credentials, so the site's cookies — kept by the proxy under this
    // review's path — go with it. Where the frame is sandboxed the proxy is
    // cross-origin to it, and the browser's default would leave them behind.
    `if(typeof i==='string'||(window.URL&&i instanceof URL)){var r=api(i);if(r){i=r;o=Object.assign({},o||{},{credentials:'include'})}}` +
    // A Request object carries its own method, headers and body; rebuilt on
    // the proxy's URL with the same, read from a clone so the original stays
    // usable to the caller.
    `else if(i&&typeof i.url==='string'){var q=api(i.url);if(q){var src=i;` +
    `var m=src.method||'GET';` +
    `var b=/^(GET|HEAD)$/i.test(m)?Promise.resolve(undefined):src.clone().arrayBuffer();` +
    `var self=this;return b.then(function(body){` +
    `return F.call(self,q,Object.assign({method:m,headers:src.headers,body:body,` +
    `signal:src.signal},o||{},{credentials:'include'}))})}}` +
    `}catch(e){}` +
    `return F.call(this,i,o)}}` +
    `var X=window.XMLHttpRequest&&XMLHttpRequest.prototype;if(X&&X.open){var O=X.open;` +
    `X.open=function(m,u){var a=Array.prototype.slice.call(arguments);` +
    `var r=api(u);if(r)a[1]=r;var x=O.apply(this,a);if(r)this.withCredentials=true;return x}}` +
    `var N=window.navigator;if(N&&typeof N.sendBeacon==='function'){var B=N.sendBeacon;` +
    `N.sendBeacon=function(u,d){var r=api(u);return B.call(N,r||u,d)}}` +
    `})()</script>`
  );
}

// Injected into the proxied page's head. Where there is no second origin, the
// frame is sandboxed without allow-same-origin, and in such a document reading
// `document.cookie`, `localStorage` or `sessionStorage` throws a SecurityError.
// Plenty of sites read one of them as their first act, and a framework that
// throws while starting renders nothing at all — measured on a Next.js shop,
// whose every product page came up blank.
//
// So each of the three is tested, and only one that throws is replaced, with
// an in-memory stand-in. The cookie stand-in starts from the site's own
// cookies, which the proxy keeps for this review and has just been sent — so a
// consent or currency choice made on an earlier page is still seen — and hands
// each cookie a script sets to /cookie, which sets it for real so the next page
// is sent it too.
//
// A frame that may keep its origin keeps its real document.cookie, but what a
// script writes to it is rescoped on the way, exactly as the proxy rescopes a
// server's Set-Cookie (see rescopeCookie() in lib/siteproxy.js). Written as the
// site meant it — `path=/; SameSite=Lax`, say — a cookie set inside a frame on
// another site is refused outright. Measured: a Next.js consent banner whose
// Accept set exactly that, and came back on every page.
function standInScript({ cookies = '', path = '/' } = {}) {
  const config = embedJson({ cookies: String(cookies || ''), path });
  return (
    `<script data-site-tester-standins>(function(){` +
    `var C=${config};` +
    `function throws(f){try{f();return false}catch(e){return true}}` +
    // The same rules as rescopeCookie(): the site's domain and scope come off,
    // this review's path and the attributes a frame needs go on.
    `var secure=location.protocol==='https:'||/(^|\\.)localhost$|^127\\.0\\.0\\.1$/.test(location.hostname);` +
    `function rescope(v){return String(v).replace(/;\\s*(domain|path|samesite|secure|partitioned|httponly)\\b(=[^;]*)?/gi,'')` +
    `+'; Path='+C.path+(secure?'; SameSite=None; Secure; Partitioned':'; SameSite=Lax')}` +
    `if(!throws(function(){return document.cookie})){` +
    `var D=Object.getOwnPropertyDescriptor(Document.prototype,'cookie');` +
    `if(D&&D.get&&D.set)try{Object.defineProperty(document,'cookie',{configurable:true,` +
    `get:function(){return D.get.call(document)},` +
    `set:function(v){D.set.call(document,rescope(v))}})}catch(e){}` +
    `}else{` +
    `var jar={};` +
    `C.cookies.split(';').forEach(function(p){var i=p.indexOf('=');if(i>0)jar[p.slice(0,i).trim()]=p.slice(i+1).trim()});` +
    // Captured now, before the network script wraps fetch: this call is to the
    // proxy itself and must not be rerouted.
    `var F=window.fetch;` +
    `Object.defineProperty(document,'cookie',{configurable:true,` +
    `get:function(){return Object.keys(jar).map(function(k){return k+'='+jar[k]}).join('; ')},` +
    `set:function(v){var s=String(v),p=s.split(';')[0],i=p.indexOf('=');if(i<1)return;var k=p.slice(0,i).trim();` +
    // A cookie is deleted by setting it already expired, either way round.
    `var age=/;\\s*max-age=(-?\\d+)/i.exec(s),exp=/;\\s*expires=([^;]+)/i.exec(s);` +
    `if((age&&+age[1]<=0)||(exp&&Date.parse(exp[1])<=Date.now()))delete jar[k];else jar[k]=p.slice(i+1).trim();` +
    `if(typeof F==='function')try{F.call(window,location.origin+C.path+'cookie',` +
    `{method:'POST',body:s,credentials:'include',keepalive:true}).catch(function(){})}catch(e){}}})}` +
    `function store(){var s={};return{` +
    `getItem:function(k){k=String(k);return Object.prototype.hasOwnProperty.call(s,k)?s[k]:null},` +
    `setItem:function(k,v){s[String(k)]=String(v)},` +
    `removeItem:function(k){delete s[String(k)]},` +
    `clear:function(){s={}},` +
    `key:function(i){var k=Object.keys(s)[i];return k===undefined?null:k},` +
    `get length(){return Object.keys(s).length}}}` +
    `['localStorage','sessionStorage'].forEach(function(n){` +
    `if(throws(function(){return window[n]}))` +
    `try{Object.defineProperty(window,n,{configurable:true,value:store()})}catch(e){}});` +
    `})()</script>`
  );
}

// Injected into the proxied page's head. Tells the review page which of the
// site's pages the frame is on, in the message the host-mirroring proxy sends
// (see rewriteProxiedHtml() in lib/siteproxy.js) — so switching to Comment
// opens the page the reviewer browsed to. Without it the review page heard
// nothing from this proxy, and commenting fell back to the page the review
// opened on: measured, browsing to a category and switching put the reviewer
// back on the review's own page.
//
// The path is the real page's, read from <base>, not location's: the frame's
// own address is /api/review/<token>/page. Every link here is a full page load
// (see the navigation script), so <base> is always the page on screen. Tracking
// parameters are dropped the same way, from the same list.
function whereScript() {
  const drop = embedJson(TRACKING_PARAMS);
  return (
    `<script data-site-tester-where>(function(){` +
    `var drop=${drop};` +
    `function here(){try{var u=new URL(document.baseURI),p=new URLSearchParams(u.search),k=[];` +
    `p.forEach(function(v,n){k.push(n)});` +
    `k.forEach(function(n){var l=n.toLowerCase();if(l.indexOf('utm_')===0||drop.indexOf(l)>=0)p.delete(n)});` +
    `var q=p.toString();return u.pathname+(q?'?'+q:'')}catch(e){return null}}` +
    `function tell(){var p=here();if(!p)return;try{parent.postMessage({source:'site-tester-siteproxy',path:p},'*')}catch(e){}}` +
    `tell();` +
    // Said again at each later milestone, and answered on demand, for the
    // reasons the host-mirroring proxy does: a single message can be missed.
    `addEventListener('DOMContentLoaded',tell);addEventListener('load',tell);` +
    `addEventListener('message',function(e){if(e.data==='site-tester-siteproxy:where')tell()});` +
    `})()</script>`
  );
}

/* ---------------- Where the proxy is served from ---------------- */

/**
 * The origin a proxied page must be served from — deliberately *not* the app's
 * own.
 *
 * The frame needs `allow-same-origin` for the site's own scripts to work at
 * all: without it the document has an opaque origin and every `localStorage`
 * or `document.cookie` access throws, which breaks carts, currency pickers and
 * most consent banners. But `allow-same-origin` on a frame served from the
 * app's origin would let the reviewed site's JavaScript reach the app's DOM and
 * call its API with a signed-in admin's cookies.
 *
 * Serving from a second origin resolves that: the frame is same-origin with
 * *itself*, so its own storage works, and it is cross-origin to the app, so it
 * can reach nothing of ours. This is the arrangement Pastel uses too — their
 * proxy answers on its own domain.
 *
 * On a development machine the swap below is free, because localhost and
 * 127.0.0.1 are different origins served by the same process. Anywhere else,
 * set PROXY_ORIGIN to a second hostname pointing at the same app.
 *
 * Returns null when no distinct origin can be found, which the caller must
 * treat as "do not grant allow-same-origin".
 */
export function proxyOrigin(appOrigin, configured = process.env.PROXY_ORIGIN) {
  if (configured) {
    try {
      const origin = new URL(configured).origin;
      return origin === appOrigin ? null : origin;
    } catch {
      return null;
    }
  }
  let url;
  try {
    url = new URL(appOrigin);
  } catch {
    return null;
  }
  const swap = { localhost: '127.0.0.1', '127.0.0.1': 'localhost' };
  const other = swap[url.hostname];
  if (!other) return null;
  url.hostname = other;
  return url.origin;
}

/**
 * The sandbox a proxied document is served under when it must not have a real
 * origin. The same rights the review frame grants a non-isolated page — scripts,
 * forms, pop-ups, downloads — and, like that frame, no allow-same-origin.
 */
export const PROXIED_SANDBOX =
  'sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads';

/**
 * May this proxied document keep a real origin, or must it be sandboxed?
 *
 * proxyOrigin() above decides where the *frame* points, but the routes that
 * serve these documents answer on every hostname the app does — including its
 * own. Opened there, the reviewed site's HTML and scripts, with its CSP
 * stripped, run as this app: same-origin with the API, holding whoever opened
 * it's session. Anybody who can point a review or a compare at a page they
 * control could then send a super admin a link that acts as them.
 *
 * So a real origin is kept only where proxyOrigin() would have sent the frame —
 * PROXY_ORIGIN when it is set, a loopback name in development — and only when
 * the browser says it is loading a frame. Everywhere else the document is
 * served under PROXIED_SANDBOX: it still renders, but as an opaque origin that
 * can reach nothing of ours.
 *
 * Hosts are compared without the scheme: behind a TLS-terminating proxy the
 * scheme seen here is the forwarded one, and a mismatch would sandbox the very
 * frame this exists to serve. A missing Sec-Fetch-Dest (an old browser) is
 * judged on the host alone.
 */
export function mayKeepOrigin({ requestOrigin, fetchDest, configured = process.env.PROXY_ORIGIN }) {
  const dest = String(fetchDest || '').toLowerCase();
  if (dest && dest !== 'iframe') return false;
  let here;
  try {
    here = new URL(requestOrigin);
  } catch {
    return false;
  }
  if (configured) {
    try {
      return new URL(configured).host === here.host;
    } catch {
      return false;
    }
  }
  return here.hostname === 'localhost' || here.hostname === '127.0.0.1';
}
