// Serving a whole reviewed site from a hostname of its own.
//
// The alternative to the `<base href>` approach in lib/proxy.js, which only serves
// the HTML document and leaves everything else to load from the real site. That
// works on a server-rendered page and fails on anything that routes in the
// browser: the app reads location.pathname, finds a path it has no route for,
// and hands the original URL to history.pushState — which throws, because it is
// not this document's origin. Its assets break too, because scripts build paths
// from location.origin rather than from <base>.
//
// The fix is to stop pretending. Give each review a hostname, mirror the path
// exactly, and proxy *every* request made against it:
//
//   http://<key>.localhost:3000/chesterfield-sofas/brown?page=2
//     ->  https://timeless.simuldigital.agency/chesterfield-sofas/brown?page=2
//
// Now location.origin is stable and location.pathname matches what the app was
// built for, so its router works, history calls are legal, and relative URLs —
// which is nearly all of them, including fetch and XHR — resolve back onto the
// proxy and are proxied in turn. This is the arrangement Pastel uses, and the
// reason theirs works on sites where the simpler approach does not.
//
// Everything here is pure, so the mapping — which is what decides what may be
// fetched — is testable without a server.
import { randomBytes } from 'node:crypto';
import { TRACKING_PARAMS } from './reviews.js';
// JSON is not enough on its own inside a <script> — see embedJson there.
import { embedJson } from './proxy.js';

/* ---------------- The hostname ---------------- */

// Lowercase letters and digits only: this ends up as a DNS label, which allows
// nothing else (the share token's base64url alphabet includes `_`, which is not
// valid in a hostname).
const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';
export const KEY_LENGTH = 24;

export function newProxyKey() {
  let out = '';
  for (const byte of randomBytes(KEY_LENGTH)) out += ALPHABET[byte % ALPHABET.length];
  return out;
}

// 24 characters from a 36-letter alphabet is ~124 bits — the key sits in a
// hostname, so like the share token it is the credential for reaching that one
// site through us, and has to be beyond guessing.
const KEY_RE = new RegExp(`^([a-z0-9]{${KEY_LENGTH}})\\.`);

/**
 * The review a request's Host header belongs to, or null for the app itself.
 *
 * Recognised by shape rather than by a configured domain, so this works on
 * `<key>.localhost:3000` in development and `<key>.proxy.example.com` in
 * production with nothing to set. The API looks the key up and refuses an
 * unknown one — this is routing, not authorisation.
 */
export function proxyKeyFromHost(host) {
  const m = KEY_RE.exec(String(host || '').toLowerCase());
  return m ? m[1] : null;
}

/**
 * Where review proxy hosts live, from PROXY_BASE.
 *
 * Unset, the proxy is a subdomain of whatever address the reviewer is already
 * on — `<key>.localhost:3000`, or `<key>.qa.example.com` for an app at
 * qa.example.com. That needs no configuration, only wildcard DNS for the app's
 * own name.
 *
 * Set, the proxy moves to a domain of its own, which is what a deployment
 * usually wants: one wildcard record and one wildcard certificate covering
 * nothing but proxied sites. Accepts a host, a host:port, or a full origin, so
 * whichever of those somebody puts in .env works.
 *
 * `off` turns proxy hosts off altogether, for a deployment that cannot have
 * wildcard DNS: the review frames the older single-document proxy on the app's
 * own address instead (/api/review/:token/page). That serves ordinary sites
 * fine but not ones that route in the browser — see looksClientRouted(). Returns
 * false for it, so a caller can tell "off" from "unset".
 *
 * Returns null for an unusable value rather than throwing — a typo in .env
 * should fall back to the derived host, not stop the app from starting.
 */
export function parseProxyBase(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return null;
  if (/^(off|none|false|0|disabled?)$/i.test(text)) return false;
  try {
    const url = new URL(text.includes('://') ? text : `https://${text}`);
    if (!url.hostname) return null;
    return {
      host: url.port ? `${url.hostname}:${url.port}` : url.hostname,
      // Only meaningful when the value said so; otherwise the browser's own
      // scheme is the right one to keep.
      protocol: text.includes('://') ? url.protocol : null,
    };
  } catch {
    return null;
  }
}

/* ---------------- The mapping ---------------- */

/**
 * The URL a proxied request is for.
 *
 * The origin always comes from the review and the path always comes from the
 * request, so there is no way to point this anywhere else — the SSRF guard is
 * the shape of the function rather than a check inside it.
 */
export function targetFor(reviewUrl, pathWithQuery) {
  const base = new URL(reviewUrl);
  const rel = String(pathWithQuery || '/');
  // Resolved against the origin alone, so a path is a path: `//evil.test/`
  // would otherwise be read as protocol-relative and change host.
  const target = new URL(rel.startsWith('/') ? rel : `/${rel}`, base.origin);
  target.protocol = base.protocol;
  target.host = base.host;
  return target;
}

/* ---------------- What comes back ---------------- */

// Headers that describe the connection we made rather than the content, or that
// only made sense on the site's own origin.
const DROP = new Set([
  // The whole point: these are the site's rules for its own origin.
  'x-frame-options',
  'content-security-policy',
  'content-security-policy-report-only',
  // We may recompress or rewrite, so upstream's framing of the body is wrong.
  'content-encoding',
  'content-length',
  'transfer-encoding',
  'connection',
  'keep-alive',
  // Told to the browser by us, not passed through.
  'strict-transport-security',
  'public-key-pins',
  'alt-svc',
]);

/**
 * Rewrite a cookie so it survives being set inside the review frame.
 *
 * Two separate problems, and the second is the one that actually bites.
 *
 * First, the cookie names the real site's domain, which does not match the host
 * serving the page — the browser drops it as a mismatch. So the domain goes.
 *
 * Second, and worse: the frame is cross-site to the page it sits in, so every
 * cookie in it is a third-party cookie, and modern browsers block those
 * outright. Measured in the frame, even a bare `plain=1; path=/` did not stick.
 * That is what makes a consent banner reappear on every page and a currency
 * choice never take.
 *
 * The way through is CHIPS: a cookie marked `Partitioned` is allowed in a
 * third-party frame, keyed to the top-level site it appears under. It requires
 * `Secure` and `SameSite=None` together — either one missing and the
 * cookie is rejected instead. The path may be narrower than `/`: measured in
 * Chromium, `Path=/api/review/<token>/` is kept and sent back in such a frame,
 * sandboxed or not — which is what the same-domain proxy relies on.
 *
 * `Secure` needs a trustworthy origin, which `localhost` counts as even over
 * plain http. Anywhere else on http it would be self-defeating, so the caller
 * says whether this context can carry it.
 */
export function rescopeCookie(value, { secureContext = true, path = '/' } = {}) {
  let out = String(value)
    // The site's own domain never matches the host serving this page.
    .replace(/;\s*domain=[^;]*/gi, '')
    // Rebuilt below, so any existing versions of these come off first.
    .replace(/;\s*samesite=(lax|strict|none)/gi, '')
    .replace(/;\s*secure/gi, '')
    .replace(/;\s*partitioned/gi, '')
    .replace(/;\s*path=[^;]*/gi, '');

  // Partitioning is all-or-nothing: without both of these the browser rejects
  // the cookie rather than storing it unpartitioned.
  out += `; Path=${path}`;
  if (secureContext) out += '; SameSite=None; Secure; Partitioned';
  else out += '; SameSite=Lax';
  return out;
}

// `localhost` is a trustworthy origin even over plain http, so a Secure cookie
// is accepted there — which is what lets partitioning work in development
// without a certificate. So is 127.0.0.1, where the same-domain proxy's frame
// sits in development (see proxyOrigin() in lib/proxy.js).
export const canCarrySecureCookies = (protocol, host) =>
  String(protocol).startsWith('https') ||
  /((^|\.)localhost|^127\.0\.0\.1)(:\d+)?$/i.test(String(host || ''));

const cookieName = (pair) => String(pair).split('=')[0].trim();

/**
 * A Cookie header with the named cookies taken out.
 *
 * For the same-domain proxy (/api/review/:token/xhr), which answers on the
 * app's own hostname: there the browser sends this app's session cookie along
 * with the site's, and forwarding it would hand a signed-in admin's session to
 * the reviewed site. The host-mirroring proxy never sees it — see FORWARD.
 */
export function withoutCookies(header, names) {
  const drop = new Set(names);
  return String(header || '')
    .split(';')
    .map((p) => p.trim())
    .filter((p) => p && !drop.has(cookieName(p)))
    .join('; ');
}

/**
 * The site's Set-Cookie headers, rescoped for the frame — see rescopeCookie().
 *
 * Taken as a list: a response commonly sets several cookies, and iterating the
 * Headers gives them back folded into one string, which a browser reads as a
 * single malformed cookie.
 *
 * `ownCookies` names cookies the site may not set — the app's own, on the
 * same-domain proxy, where a site cookie of that name would overwrite the
 * reviewer's session. `path` narrows every cookie to one path, which the
 * same-domain proxy needs: there every review shares one hostname, and two
 * reviewed sites that both set PHPSESSID would otherwise read each other's.
 */
export function rescopedSetCookies(headers, { secureContext = true, ownCookies = [], path = '/' } = {}) {
  const own = new Set(ownCookies);
  return (typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : [])
    .filter((c) => !own.has(cookieName(c)))
    .map((c) => rescopeCookie(c, { secureContext, path }));
}

export function proxyResponseHeaders(headers, options = {}) {
  const out = {};
  for (const [key, value] of headers) {
    const k = key.toLowerCase();
    if (DROP.has(k) || k === 'set-cookie') continue;
    out[key] = value;
  }
  const cookies = rescopedSetCookies(headers, options);
  if (cookies.length) out['set-cookie'] = cookies;
  return out;
}

// Request headers worth forwarding. An allow-list, because forwarding
// everything sends the wrong Host and whatever else the browser happened to
// attach.
//
// `cookie` is on it, and has to be: a site that sets a cookie and redirects —
// a currency picker, a consent banner, a basket — will redirect forever if the
// cookie never comes back. What arrives here are cookies for the review's own
// hostname, which are the *site's* own, re-scoped on the way out by
// proxyResponseHeaders(). This app's session cookie is host-only on its own
// hostname, so it is never sent to a subdomain and cannot leak through here.
const FORWARD = [
  'accept',
  'accept-language',
  'user-agent',
  'referer',
  'content-type',
  'range',
  'cookie',
];

export function upstreamRequestHeaders(incoming, { host, userAgent }) {
  const out = { host };
  for (const name of FORWARD) {
    const value = incoming[name];
    if (value) out[name] = Array.isArray(value) ? value.join(', ') : value;
  }
  if (userAgent) out['user-agent'] = userAgent;
  // Compression is negotiated by us so the body can be rewritten.
  out['accept-encoding'] = 'identity';
  return out;
}

/* ---------------- Rewriting the document ---------------- */

// Most URLs in a proxied page are relative and need nothing: they resolve
// against the proxy host and come back through here. Absolute ones pointing at
// the real site are the exception — following one would leave the proxy and hit
// the framing headers this exists to avoid.
//
// Handled with a script rather than by rewriting the markup, because the same
// URLs are also built at runtime by the site's own JavaScript, which no amount
// of HTML rewriting reaches.
export function rewriteProxiedHtml(html, { origin }) {
  const config = embedJson({ origin });
  const script =
    `<script data-site-tester-siteproxy>(function(){` +
    `var C=${config};` +
    // Everything the site might navigate to on its own origin, mapped onto
    // ours. Path and query are kept exactly, which is the whole point.
    //
    // The destination is location.origin — read in the browser rather than
    // passed in from the server. Behind the front end's proxy the server sees
    // only its own internal address, so anything it told us here would send
    // the frame to the wrong place.
    `function map(u){try{var x=new URL(u,location.href);` +
    `if(x.origin!==C.origin)return null;` +
    `return location.origin+x.pathname+x.search+x.hash}catch(e){return null}}` +
    `document.addEventListener('click',function(e){` +
    `if(e.defaultPrevented||e.button!==0||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;` +
    `var t=e.target;while(t&&t.nodeType!==1)t=t.parentNode;` +
    `var a=t&&t.closest?t.closest('a[href]'):null;if(!a)return;` +
    `var h=a.getAttribute('href');` +
    `if(!h||h.charAt(0)==='#'||/^(javascript|mailto|tel|sms):/i.test(h))return;` +
    `var m=map(h);if(!m)return;` +
    `e.preventDefault();location.href=m` +
    `},true);` +
    `document.addEventListener('submit',function(e){` +
    `var f=e.target;if(!f||f.nodeType!==1)return;` +
    `var act=f.getAttribute('action');if(!act)return;` +
    `var m=map(act);if(!m)return;f.setAttribute('action',m)` +
    `},true);` +
    // Requests the site makes to itself by *absolute* URL. Relative ones need
    // nothing — they already resolve onto this host — but plenty of sites build
    // an absolute one from a config value, and from here that is cross-origin
    // and blocked by CORS. Pointing it back at this host makes it same-origin
    // again and it is proxied like everything else.
    `var of=window.fetch;` +
    `if(of)window.fetch=function(input,init){try{` +
    `if(typeof input==='string'){var a=map(input);if(a)input=a}` +
    `else if(input&&input.url){var b=map(input.url);if(b)input=new Request(b,input)}` +
    `}catch(e){}return of.call(this,input,init)};` +
    `var xo=XMLHttpRequest.prototype.open;` +
    `XMLHttpRequest.prototype.open=function(method,url){` +
    `try{var m=map(url);if(m)url=m}catch(e){}` +
    `var rest=[].slice.call(arguments,2);` +
    `return xo.apply(this,[method,url].concat(rest))};` +
    // Cookies the site writes from JavaScript. Consent banners and currency
    // pickers almost always name their own domain — `domain=.theirsite.com` —
    // and on this host the browser drops such a cookie without a word. The
    // banner then returns on every page, and the choice never sticks.
    //
    // The same treatment the server's Set-Cookie gets: drop the domain so the
    // cookie belongs to the host actually serving the page, and strip the
    // page's own SameSite/Secure/Partitioned so they can be set to what this
    // address supports — plain http in development cannot carry Secure.
    // Partitioned for the same reason the server's cookies are — see
    // rescopeCookie(). Decided here rather than passed in, because whether a
    // Secure cookie is usable depends on the address the browser is actually on.
    `var sec=location.protocol==='https:'||/(^|\\.)localhost(:\\d+)?$/i.test(location.host);` +
    `function fix(v){v=String(v)` +
    `.replace(/;\\s*domain=[^;]*/gi,'')` +
    `.replace(/;\\s*samesite=(lax|strict|none)/gi,'')` +
    `.replace(/;\\s*secure/gi,'')` +
    `.replace(/;\\s*partitioned/gi,'')` +
    `.replace(/;\\s*path=[^;]*/gi,'');` +
    `return v+'; Path=/'+(sec?'; SameSite=None; Secure; Partitioned':'; SameSite=Lax')}` +
    `try{var cd=Object.getOwnPropertyDescriptor(Document.prototype,'cookie');` +
    `if(cd&&cd.set&&cd.get)Object.defineProperty(document,'cookie',{configurable:true,` +
    `get:function(){return cd.get.call(document)},` +
    `set:function(v){cd.set.call(document,fix(v))}` +
    `})}catch(e){}` +
    // Which page of the site the reviewer is on, told to the review page above.
    // Being cross-origin, that page can read nothing from this frame — not even
    // location — so without this, switching to commenting could only ever go
    // back to the page the review started on. It is the path and query only:
    // the host is ours, not the site's, and is no use to anyone up there.
    //
    // Sent on arrival and after every client-side route change, because on a
    // site that routes in the browser no navigation event fires at all.
    // Tracking parameters are dropped before the path leaves this frame, so
    // the page above and the server agree about which page this is. They must:
    // a pin is filed under the path it was left on, and `_gl` changes on every
    // navigation — announce it raw and coming back to a page you commented on
    // lands you somewhere that has never existed, with none of your pins on it.
    // The list is TRACKING_PARAMS in lib/reviews.js, inlined here rather than
    // copied, so there is one place to add to. See normalisePath, which does
    // the same thing to what is stored.
    `var drop=${JSON.stringify(TRACKING_PARAMS)};` +
    `function clean(){var s=location.search;if(!s||s==='?')return '';` +
    `try{var p=new URLSearchParams(s.slice(1)),k=[];p.forEach(function(v,n){k.push(n)});` +
    `k.forEach(function(n){var l=n.toLowerCase();` +
    `if(l.indexOf('utm_')===0||drop.indexOf(l)>=0)p.delete(n)});` +
    `var o=p.toString();return o?'?'+o:''}catch(e){return s}}` +
    `function tell(){try{parent.postMessage(` +
    `{source:'site-tester-siteproxy',path:location.pathname+clean()},'*')}catch(e){}}` +
    `tell();` +
    // Said again at each later milestone, and answered on demand. A single
    // announcement is a single point of failure: measured, one navigation's
    // message did not arrive, and the page above then went on believing the
    // reviewer was still where they had been — or, if it was the first that
    // went missing, back on the page the review opened on. Which is what
    // "commenting jumps to the home page" was.
    `addEventListener('DOMContentLoaded',tell);addEventListener('load',tell);` +
    `addEventListener('popstate',tell);addEventListener('hashchange',tell);` +
    `addEventListener('message',function(e){if(e.data==='site-tester-siteproxy:where')tell()});` +
    `['pushState','replaceState'].forEach(function(k){var o=history[k];` +
    `if(typeof o==='function')history[k]=function(){var r=o.apply(this,arguments);tell();return r}});` +
    `})()</script>`;

  const out = String(html);
  if (/<\/body>/i.test(out)) return out.replace(/<\/body>/i, script + '</body>');
  return out + script;
}

export const isHtml = (contentType) =>
  /^\s*(text\/html|application\/xhtml\+xml)/i.test(String(contentType || ''));

// A redirect that is permanent for the site is not permanent for a review host,
// which is a temporary mapping onto it. 301 and 308 are cacheable for ever by
// default and browsers do keep them for the whole profile, so one wrong hop from
// here outlives its own fix — a hard reload does not reach the network, and the
// reviewer sees "redirected you too many times" until they clear site data.
// Measured on a trailing-slash mistake that kept looping for days after it was
// fixed, out of cache alone. Downgrading says the same thing without the
// forever: the browser follows it, and asks again next time.
export const temporaryStatus = (status) =>
  ({ 301: 302, 308: 307 })[Number(status)] || Number(status);
