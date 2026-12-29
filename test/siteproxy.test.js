// Serving a whole reviewed site from a hostname of its own.
//
// The mapping is the security boundary here, and it is a different shape from
// the one in lib/proxy.js: there is no URL to validate, because the origin
// always comes from the review and the path always comes from the request. So
// the tests are about that being *true* — that no path can reach another host.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  newProxyKey,
  proxyKeyFromHost,
  targetFor,
  proxyResponseHeaders,
  upstreamRequestHeaders,
  rewriteProxiedHtml,
  isHtml,
  rescopeCookie,
  canCarrySecureCookies,
  withoutCookies,
  rescopedSetCookies,
  parseProxyBase,
  temporaryStatus,
  KEY_LENGTH,
} from '../lib/siteproxy.js';

/* ---------------- The hostname ---------------- */

test('a key is a valid DNS label and unique', () => {
  const seen = new Set();
  for (let i = 0; i < 200; i++) {
    const key = newProxyKey();
    // Hostnames allow letters, digits and hyphens — not the share token's `_`.
    assert.match(key, new RegExp(`^[a-z0-9]{${KEY_LENGTH}}$`));
    seen.add(key);
  }
  assert.equal(seen.size, 200);
});

test('a proxy host is recognised, whatever the domain under it', () => {
  const key = 'a'.repeat(KEY_LENGTH);
  assert.equal(proxyKeyFromHost(`${key}.localhost:3000`), key);
  assert.equal(proxyKeyFromHost(`${key}.proxy.example.com`), key);
  assert.equal(proxyKeyFromHost(`${key.toUpperCase()}.localhost`), key, 'hosts are case-insensitive');
});

test('the app’s own hosts are not mistaken for a proxy host', () => {
  for (const host of [
    'localhost:3000',
    '127.0.0.1:3000',
    'qa.example.com',
    'dashboard.example.com',
    '',
    undefined,
    // Right shape, wrong length — a real subdomain must not be swallowed.
    'a'.repeat(KEY_LENGTH - 1) + '.localhost',
    'a'.repeat(KEY_LENGTH + 1) + '.localhost',
    // A key-shaped label has to be the *first* one.
    'www.' + 'a'.repeat(KEY_LENGTH) + '.localhost',
  ]) {
    assert.equal(proxyKeyFromHost(host), null, `${host} must not route to the proxy`);
  }
});

/* ---------------- Where proxy hosts live ---------------- */

test('PROXY_BASE accepts whatever somebody puts in .env', () => {
  assert.deepEqual(parseProxyBase('review-proxy.example.com'), {
    host: 'review-proxy.example.com',
    protocol: null,
  });
  assert.deepEqual(parseProxyBase('review-proxy.example.com:8443'), {
    host: 'review-proxy.example.com:8443',
    protocol: null,
  });
  // A full origin also names the scheme, which then wins over the browser's.
  assert.deepEqual(parseProxyBase('https://review-proxy.example.com'), {
    host: 'review-proxy.example.com',
    protocol: 'https:',
  });
  assert.deepEqual(parseProxyBase('  http://localhost:3000  '), {
    host: 'localhost:3000',
    protocol: 'http:',
  });
});

test('an unset or unusable PROXY_BASE falls back rather than failing', () => {
  // A typo in .env should leave the proxy on a subdomain of the app's own
  // address, not stop the app from starting.
  for (const raw of ['', '   ', undefined, null, 'http://', '://nope']) {
    assert.equal(parseProxyBase(raw), null, `${JSON.stringify(raw)} must fall back`);
  }
});

test('PROXY_BASE=off turns proxy hosts off, distinct from unset', () => {
  // A deployment without wildcard DNS frames the same-domain proxy instead.
  // false, not null: null means "derive the host", which is what fails there.
  for (const raw of ['off', 'OFF', ' off ', 'none', 'false', '0', 'disabled']) {
    assert.equal(parseProxyBase(raw), false, `${JSON.stringify(raw)} must turn it off`);
  }
  // A real hostname that merely contains the word is still a hostname.
  assert.deepEqual(parseProxyBase('off.example.com'), { host: 'off.example.com', protocol: null });
});

/* ---------------- The mapping ---------------- */

const REVIEW = 'https://shop.example.com/products/sofa';

test('the path comes from the request and the origin from the review', () => {
  assert.equal(targetFor(REVIEW, '/').href, 'https://shop.example.com/');
  assert.equal(targetFor(REVIEW, '/basket').href, 'https://shop.example.com/basket');
  assert.equal(
    targetFor(REVIEW, '/search?q=grey+sofa').href,
    'https://shop.example.com/search?q=grey+sofa'
  );
  // Deep paths and encoded characters survive intact — a client-side router
  // reads these and has to see what the site was built for.
  assert.equal(
    targetFor(REVIEW, '/a/b/c%20d?x=1&y=2').href,
    'https://shop.example.com/a/b/c%20d?x=1&y=2'
  );
});

test('no path can reach another host', () => {
  // There is no URL parameter to abuse, but a path that *looks* like a URL must
  // not be read as one. This is the whole SSRF story for this route.
  for (const path of [
    '//evil.test/',
    '//evil.test',
    'https://evil.test/',
    'http://169.254.169.254/latest/meta-data/',
    '/\\evil.test',
    '///evil.test/',
  ]) {
    const out = targetFor(REVIEW, path);
    assert.equal(out.host, 'shop.example.com', `${path} escaped to ${out.host}`);
    assert.equal(out.protocol, 'https:');
  }
});

test('a review on plain HTTP stays on plain HTTP', () => {
  assert.equal(targetFor('http://localhost:4200/', '/two').href, 'http://localhost:4200/two');
});

/* ---------------- Headers ---------------- */

test('the headers that would block framing are dropped', () => {
  const out = proxyResponseHeaders(
    new Headers({
      'content-type': 'text/html',
      'x-frame-options': 'SAMEORIGIN',
      'content-security-policy': "frame-ancestors 'none'",
      'content-encoding': 'gzip',
      'content-length': '1234',
      'strict-transport-security': 'max-age=63072000',
      'x-kept': 'yes',
    })
  );
  for (const gone of [
    'x-frame-options',
    'content-security-policy',
    'content-encoding',
    'content-length',
    'strict-transport-security',
  ]) {
    assert.equal(gone in out, false, `${gone} must not be passed on`);
  }
  assert.equal(out['x-kept'], 'yes');
});

test('a cookie is rewritten to survive a third-party frame', () => {
  // Two problems. The site's own domain never matches the host serving the
  // page, so it goes. And the frame is cross-site to the page it sits in, so
  // every cookie in it is third-party and blocked outright — measured in the
  // frame, even a bare `plain=1; path=/` did not stick. CHIPS is the way
  // through, and it needs Partitioned, Secure, SameSite=None and Path=/
  // together or the browser rejects the cookie instead.
  const out = rescopeCookie('cur=GBP; Domain=.shop.example.com; Path=/products');
  assert.doesNotMatch(out, /domain=/i, 'the site’s domain cannot apply here');
  assert.match(out, /cur=GBP/, 'the value survives');
  assert.match(out, /; Path=\/(;|$)/, 'partitioning requires a root path');
  assert.match(out, /SameSite=None/);
  assert.match(out, /Secure/);
  assert.match(out, /Partitioned/);
});

test('the partition attributes are not doubled up', () => {
  // A site that already sets some of them must not end up with two.
  const out = rescopeCookie('a=1; Path=/; SameSite=Lax; Secure; Partitioned');
  assert.equal((out.match(/SameSite=/gi) || []).length, 1);
  assert.equal((out.match(/Secure/gi) || []).length, 1);
  assert.equal((out.match(/Partitioned/gi) || []).length, 1);
  assert.equal((out.match(/Path=/gi) || []).length, 1);
});

test('without a trustworthy origin the cookie is not marked Secure', () => {
  // Secure on plain http would be self-defeating: the browser would drop it.
  const out = rescopeCookie('a=1', { secureContext: false });
  assert.doesNotMatch(out, /Secure/);
  assert.doesNotMatch(out, /Partitioned/);
  assert.match(out, /SameSite=Lax/);
});

test('localhost counts as trustworthy, so development needs no certificate', () => {
  assert.equal(canCarrySecureCookies('https:', 'anything.example.com'), true);
  assert.equal(canCarrySecureCookies('http:', 'abc.localhost:3000'), true);
  assert.equal(canCarrySecureCookies('http:', 'localhost'), true);
  // Where the same-domain proxy's frame sits in development.
  assert.equal(canCarrySecureCookies('http:', '127.0.0.1:3000'), true);
  assert.equal(canCarrySecureCookies('http:', 'qa.example.com'), false);
  assert.equal(canCarrySecureCookies('http:', '127.0.0.1.example.com'), false, 'a lookalike is not loopback');
});

/* ---------------- The same-domain proxy's cookies ---------------- */

test('our session cookie is taken out of what goes to the site', () => {
  // The same-domain proxy answers on the app's hostname, where the browser
  // sends st_sid along with the site's own cookies.
  assert.equal(withoutCookies('PHPSESSID=abc; st_sid=SECRET; consent=1', ['st_sid']), 'PHPSESSID=abc; consent=1');
  assert.equal(withoutCookies('st_sid=SECRET', ['st_sid']), '');
  assert.equal(withoutCookies(undefined, ['st_sid']), '');
  // By name, exactly — a site cookie that merely contains the name stays.
  assert.equal(withoutCookies('my_st_sid=1; st_sid_x=2', ['st_sid']), 'my_st_sid=1; st_sid_x=2');
});

test('the same-domain proxy keeps each review’s cookies to its own path', () => {
  // Every review shares the app's hostname there, so without this two sites
  // that both set PHPSESSID would read each other's.
  const h = new Headers();
  h.append('set-cookie', 'PHPSESSID=abc; Path=/; Domain=.shop.example.com; HttpOnly');
  h.append('set-cookie', 'consent=1');
  const out = rescopedSetCookies(h, { path: '/api/review/rvw_x/' });
  assert.equal(out.length, 2);
  for (const c of out) {
    assert.match(c, /; Path=\/api\/review\/rvw_x\/;/);
    assert.equal((c.match(/path=/gi) || []).length, 1, 'the site’s own Path is replaced, not added to');
    assert.doesNotMatch(c, /domain=/i);
  }
  assert.match(out[0], /HttpOnly/, 'the site’s other attributes survive');
  // Unchanged for the host-mirroring proxy, which owns its whole hostname.
  assert.match(rescopeCookie('a=1'), /; Path=\/;/);
});

test('the site may not set a cookie with our session’s name', () => {
  const h = new Headers();
  h.append('set-cookie', 'st_sid=planted; Path=/');
  h.append('set-cookie', 'consent=1; Path=/');
  const out = proxyResponseHeaders(h, { ownCookies: ['st_sid'] });
  assert.equal(out['set-cookie'].length, 1);
  assert.match(out['set-cookie'][0], /^consent=1/);
  // Nothing left means no header at all, not an empty one.
  const only = new Headers();
  only.append('set-cookie', 'st_sid=planted');
  assert.equal(proxyResponseHeaders(only, { ownCookies: ['st_sid'] })['set-cookie'], undefined);
});

test('several cookies stay several cookies', () => {
  // Iterating Headers folds them into one string, which a browser reads as a
  // single malformed cookie and drops.
  const h = new Headers();
  h.append('set-cookie', 'a=1; Domain=.shop.example.com; Path=/');
  h.append('set-cookie', 'b=2; Path=/');
  const out = proxyResponseHeaders(h);

  assert.ok(Array.isArray(out['set-cookie']), 'must be a list, not a joined string');
  assert.equal(out['set-cookie'].length, 2);
  assert.match(out['set-cookie'][0], /^a=1/);
  assert.match(out['set-cookie'][1], /^b=2/);
  assert.doesNotMatch(out['set-cookie'].join('|'), /domain=/i);
});

test('the site’s own cookies go upstream, but nothing of ours can', () => {
  const out = upstreamRequestHeaders(
    {
      accept: 'text/html',
      'accept-language': 'en-GB',
      cookie: 'cur=GBP; consent=1',
      authorization: 'Bearer ours',
      host: 'key.localhost:3000',
      'x-forwarded-for': '203.0.113.9',
    },
    { host: 'shop.example.com', userAgent: 'SiteTester' }
  );

  assert.equal(out.host, 'shop.example.com', 'the site is addressed by its own name');
  assert.equal(out.accept, 'text/html');
  assert.equal(out['user-agent'], 'SiteTester');
  // Forwarded on purpose: these are cookies for the review's own hostname, so
  // they are the site's. Without them a set-cookie-and-redirect flow loops.
  assert.equal(out.cookie, 'cur=GBP; consent=1');
  // This app's session cookie is host-only on its own hostname, so the browser
  // never sends it to a subdomain and it cannot arrive here to be forwarded.
  assert.equal('authorization' in out, false);
  assert.equal('x-forwarded-for' in out, false, 'the reviewer’s address is not the site’s business');
  // We decompress so the body can be rewritten.
  assert.equal(out['accept-encoding'], 'identity');
});

test('isHtml decides what gets rewritten', () => {
  assert.equal(isHtml('text/html; charset=utf-8'), true);
  assert.equal(isHtml('application/xhtml+xml'), true);
  assert.equal(isHtml('text/css'), false);
  assert.equal(isHtml('application/javascript'), false);
  assert.equal(isHtml('image/png'), false);
  assert.equal(isHtml(''), false);
  assert.equal(isHtml(undefined), false);
});

/* ---------------- Rewriting the document ---------------- */

test('navigation is mapped using the browser’s own origin', () => {
  // Not an origin passed in from the server: behind the front end's proxy this
  // process sees only its internal address, and anything it named here would
  // send the frame somewhere that does not exist.
  const out = rewriteProxiedHtml('<html><body>hi</body></html>', {
    origin: 'https://shop.example.com',
  });
  assert.match(out, /data-site-tester-siteproxy/);
  assert.match(out, /location\.origin\+x\.pathname\+x\.search\+x\.hash/);
  assert.match(out, /"origin":"https:\/\/shop\.example\.com"/);
});

test('requests the site makes to itself by absolute URL are mapped too', () => {
  // Relative ones need nothing. Absolute ones are cross-origin from here and
  // die on CORS, which is what broke a real site's AJAX.
  const out = rewriteProxiedHtml('<html><body></body></html>', {
    origin: 'https://shop.example.com',
  });
  assert.match(out, /window\.fetch=function/, 'fetch has to be mapped');
  assert.match(out, /XMLHttpRequest\.prototype\.open=function/, 'and XHR');
  // The original is called through, not replaced.
  assert.match(out, /return of\.call\(this,input,init\)/);
  assert.match(out, /return xo\.apply\(this,\[method,url\]\.concat\(rest\)\)/);
});

test('cookies the site writes from JavaScript are re-scoped too', () => {
  // A consent banner names its own domain, and on this host the browser drops
  // such a cookie silently — so the banner comes back on every page and the
  // choice never sticks. Same treatment as the server's Set-Cookie.
  const out = rewriteProxiedHtml('<html><body></body></html>', {
    origin: 'https://shop.example.com',
  });
  assert.match(out, /Object\.defineProperty\(document,'cookie'/);
  assert.match(out, /domain=\[\^;\]\*/, 'the domain attribute has to be stripped');
  assert.match(out, /cd\.get\.call\(document\)/, 'reading must still work');
});

test('the script is appended when there is no closing body', () => {
  const out = rewriteProxiedHtml('<html><head></head>', { origin: 'https://shop.example.com' });
  assert.match(out, /data-site-tester-siteproxy/);
});

test('nothing embedded can close the script element', () => {
  const out = rewriteProxiedHtml('<html><body></body></html>', {
    origin: 'https://x.test/</script><img src=y onerror=alert(1)>',
  });
  const script = out.slice(out.indexOf('<script data-site-tester-siteproxy>'));
  const body = script.slice(0, script.indexOf('</script>'));
  assert.doesNotMatch(body, /<\/script/i);
  assert.doesNotMatch(out, /<img src=y onerror/);
  assert.match(body, /\\u003C/);
});

test('the document is otherwise left alone', () => {
  // No URL rewriting at all: relative URLs already resolve onto the proxy host,
  // which is the point of mirroring the path.
  const html = '<html><head><link rel="stylesheet" href="/a.css"></head><body>' +
    '<img src="/img/x.png"><a href="/two">two</a></body></html>';
  const out = rewriteProxiedHtml(html, { origin: 'https://shop.example.com' });
  assert.match(out, /href="\/a\.css"/);
  assert.match(out, /src="\/img\/x\.png"/);
  assert.match(out, /href="\/two"/);
});

/* ---------------- The front end's half of the contract ---------------- */

// Two facts live in web/, are load-bearing for the proxy, and are invisible to
// every test above — both were bugs that cost a long afternoon on a real site.
// Asserted against the source because a mistake here has no local symptom: the
// site loads, and only a second click reveals it.

test('Next does not normalise trailing slashes', () => {
  const cfg = readFileSync(new URL('../web/next.config.ts', import.meta.url), 'utf8');
  assert.match(
    cfg,
    /skipTrailingSlashRedirect:\s*true/,
    // Measured: a site that answers /us with a redirect to /us/ and /us/ with a
    // 200 becomes an infinite redirect if the slash is stripped on the way in,
    // because the two normalisations disagree forever.
    'without this, a proxied path ending in / redirects in a loop'
  );
});

test('the browser-facing host reaches the API', () => {
  const src = readFileSync(new URL('../web/proxy.ts', import.meta.url), 'utf8');
  assert.match(src, /x-forwarded-host/, 'rescopeCookie decides Partitioned from this');
  assert.match(src, /x-forwarded-proto/);
  // Rewriting dials the API's loopback origin, so its own view of the request
  // says plain http to 127.0.0.1 — which reads as "cannot carry Secure
  // cookies", silently unpartitioning every cookie the proxied site sets.
  assert.match(src, /request:\s*\{\s*headers\s*\}/, 'the headers must be attached to the rewrite');
});

/* ---------------- Redirects ---------------- */

test('a permanent redirect is passed on as a temporary one', () => {
  // A review host is a temporary mapping onto somebody else's site, so nothing
  // it says about a URL should be cached for the life of the profile.
  assert.equal(temporaryStatus(301), 302);
  assert.equal(temporaryStatus(308), 307);
});

test('every other status is left alone', () => {
  for (const s of [200, 204, 302, 303, 304, 307, 404, 500]) {
    assert.equal(temporaryStatus(s), s);
  }
});

test('the frame says where it is more than once, and on request', () => {
  const out = rewriteProxiedHtml('<html><body></body></html>', { origin: 'https://shop.example.com' });
  // One announcement is a single point of failure: measured, a navigation's
  // message did not arrive and the page above kept showing the page before it —
  // or the page the review opened on, which is what looked like a redirect home.
  assert.match(out, /addEventListener\('DOMContentLoaded',tell\)/);
  assert.match(out, /addEventListener\('load',tell\)/);
  assert.match(out, /site-tester-siteproxy:where/, 'and it must answer when asked');
  // Only the path and query. The host in that frame is ours, not the site's,
  // so it must never be part of what is announced.
  assert.match(out, /path:location\.pathname\+clean\(\)/);
  assert.doesNotMatch(out, /path:location\.href/);
});

// The query is announced, but not the part of it that changes on every
// navigation. See TRACKING_PARAMS in lib/reviews.js for what this cost before
// it was done: pins filed under a path no later visit ever asks for.
test('the frame drops tracking parameters before announcing where it is', () => {
  const out = rewriteProxiedHtml('<html><body></body></html>', { origin: 'https://shop.example.com' });
  assert.match(out, /function clean\(\)/);
  assert.match(out, /utm_/, 'the utm_ family is dropped by prefix');
  assert.match(out, /"_gl"/, "and Google's linker by name");

  // Run the injected function for real rather than trusting the string: this
  // is browser code living in a server file, and nothing else ever executes it.
  const script = out.match(/var drop=\[.*?return o\?'\?'\+o:''\}catch\(e\)\{return s\}\}/s);
  assert.ok(script, 'the cleaner should be in the injected script');
  const clean = new Function(
    'location',
    'URLSearchParams',
    script[0] + '; return clean()'
  );
  const at = (search) => clean({ search }, URLSearchParams);

  assert.equal(at('?_gl=1*1hb5fuw*_gcl_au*MTQ1'), '');
  assert.equal(at('?utm_source=mail&utm_medium=email'), '');
  assert.equal(at('?q=leather&_gl=x&page=2'), '?q=leather&page=2');
  assert.equal(at('?q=sofa'), '?q=sofa', 'a real parameter is still the page');
  assert.equal(at(''), '');
  assert.equal(at('?'), '');
});
