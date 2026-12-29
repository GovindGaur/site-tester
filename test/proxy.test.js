// Serving a reviewed page from our own origin so it can be framed and used.
//
// The weight here is on resolveTarget(): it is the only thing standing between
// a public share link and a server that will fetch arbitrary URLs on request,
// so its refusals are tested far more thoroughly than its acceptances.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {
  resolveTarget,
  siteOrigins,
  redirectsToItself,
  landedOnSameOrigin,
  stripHeaders,
  rewriteHtml,
  proxyOrigin,
  looksClientRouted,
  cannotProxyPage,
  proxyErrorPage,
  InvalidTarget,
  mayKeepOrigin,
  PROXIED_SANDBOX,
} from '../lib/proxy.js';

const REVIEW = 'https://shop.example.com/products/sofa';

/* ---------------- What may be fetched ---------------- */

test('an absent target means the review’s own page', () => {
  assert.equal(resolveTarget(REVIEW, undefined).href, REVIEW);
  assert.equal(resolveTarget(REVIEW, '').href, REVIEW);
});

test('a relative link is resolved against the reviewed page', () => {
  // This is how a link in the proxied document comes back to us.
  assert.equal(resolveTarget(REVIEW, '/basket').href, 'https://shop.example.com/basket');
  assert.equal(resolveTarget(REVIEW, 'chair').href, 'https://shop.example.com/products/chair');
  assert.equal(
    resolveTarget(REVIEW, '/search?q=grey+sofa').href,
    'https://shop.example.com/search?q=grey+sofa'
  );
});

test('anywhere off the reviewed origin is refused', () => {
  // The whole SSRF guard. Every one of these is a way the endpoint could
  // otherwise be turned into a fetcher for somebody else's network.
  const off = [
    'https://evil.example.com/',
    'http://169.254.169.254/latest/meta-data/',   // cloud instance metadata
    'http://127.0.0.1:3001/api/sites',            // this app's own API
    'http://localhost/',
    'http://[::1]/',
    'https://shop.example.com.evil.test/',        // suffix, not the same host
    'https://sub.shop.example.com/',              // a different host
    'https://shop.example.com:8443/',             // a different port
    'http://shop.example.com/',                   // plain HTTP of the same host
  ];
  for (const u of off) {
    assert.throws(() => resolveTarget(REVIEW, u), InvalidTarget, `${u} must be refused`);
  }
});

test('a scheme that is not http(s) is refused', () => {
  for (const u of [
    'file:///etc/passwd',
    'ftp://shop.example.com/',
    'data:text/html,<script>alert(1)</script>',
    'javascript:alert(1)',
    'gopher://shop.example.com/',
  ]) {
    assert.throws(() => resolveTarget(REVIEW, u), InvalidTarget, `${u} must be refused`);
  }
});

test('a protocol-relative URL cannot smuggle in another host', () => {
  // `//evil.test/` inherits the scheme and would otherwise resolve to a live
  // https URL on a host nobody authorised.
  assert.throws(() => resolveTarget(REVIEW, '//evil.test/'), InvalidTarget);
});

test('the fragment is dropped, being no business of the server', () => {
  assert.equal(resolveTarget(REVIEW, '/basket#items').href, 'https://shop.example.com/basket');
});

test('a review with an unusable URL cannot be proxied at all', () => {
  assert.throws(() => resolveTarget('not-a-url', '/'), InvalidTarget);
});

test('landedOnSameOrigin closes the redirect hole', () => {
  // Redirects are followed, so an open redirect on the site would otherwise be
  // a second way to reach a third host through us.
  assert.equal(landedOnSameOrigin(REVIEW, 'https://shop.example.com/basket'), true);
  assert.equal(landedOnSameOrigin(REVIEW, 'https://evil.example.com/'), false);
  assert.equal(landedOnSameOrigin(REVIEW, 'http://shop.example.com/'), false);
  assert.equal(landedOnSameOrigin(REVIEW, 'nonsense'), false);
});

/* ---------------- What is served back ---------------- */

test('the headers that would block framing are stripped', () => {
  const upstream = new Headers({
    'content-type': 'text/html',
    'x-frame-options': 'SAMEORIGIN',
    'content-security-policy': "frame-ancestors 'none'",
    'content-security-policy-report-only': "default-src 'none'",
    'set-cookie': 'session=abc',
    'content-length': '1234',
    'content-encoding': 'gzip',
    'cache-control': 'public, max-age=600',
    'x-something-harmless': 'kept',
  });
  const out = stripHeaders(upstream);

  for (const gone of [
    'x-frame-options',
    'content-security-policy',
    'content-security-policy-report-only',
    'set-cookie',
    'content-length',
    'content-encoding',
    'cache-control',
  ]) {
    assert.equal(gone in out, false, `${gone} must not be passed on`);
  }
  assert.equal(out['x-something-harmless'], 'kept');
});

test('a base tag is injected so sub-resources load from the real site', () => {
  const out = rewriteHtml('<html><head><title>x</title></head><body>hi</body></html>', {
    baseUrl: 'https://shop.example.com/products/sofa',
    proxyPrefix: '/api/review/rvw_x/page?u=',
  });
  assert.match(out, /<base href="https:\/\/shop\.example\.com\/products\/sofa">/);
  // Before anything that could load: a <base> only applies to what follows it.
  assert.ok(out.indexOf('<base') < out.indexOf('<title>'), 'the base must come first');
});

test('the site’s own base tag is removed, so ours decides', () => {
  const out = rewriteHtml('<head><base href="/assets/"></head><body></body>', {
    baseUrl: 'https://shop.example.com/',
    proxyPrefix: '/p?u=',
  });
  assert.equal((out.match(/<base/g) || []).length, 1, 'exactly one base survives');
  assert.match(out, /<base href="https:\/\/shop\.example\.com\/">/);
});

test('a CSP set in the document is removed as well as the header one', () => {
  const out = rewriteHtml(
    `<head><meta http-equiv="Content-Security-Policy" content="frame-ancestors 'none'">` +
      `<meta http-equiv='X-Frame-Options' content='DENY'></head><body></body>`,
    { baseUrl: 'https://shop.example.com/', proxyPrefix: '/p?u=' }
  );
  assert.doesNotMatch(out, /Content-Security-Policy/i);
  assert.doesNotMatch(out, /X-Frame-Options/i);
});

test('a document with no head or html still gets its base', () => {
  const bare = rewriteHtml('<p>fragment</p>', {
    baseUrl: 'https://shop.example.com/',
    proxyPrefix: '/p?u=',
  });
  assert.match(bare, /<base href="https:\/\/shop\.example\.com\/">/);

  const noHead = rewriteHtml('<html><body>hi</body></html>', {
    baseUrl: 'https://shop.example.com/',
    proxyPrefix: '/p?u=',
  });
  assert.match(noHead, /<head><base href="https:\/\/shop\.example\.com\/">/);
});

test('the navigation script is injected with its origin', () => {
  const out = rewriteHtml('<html><head></head><body></body></html>', {
    baseUrl: 'https://shop.example.com/products/sofa',
    proxyPrefix: '/api/review/rvw_x/page?u=',
  });
  assert.match(out, /data-site-tester-proxy/);
  assert.match(out, /"origin":"https:\/\/shop\.example\.com"/);
  assert.match(out, /"prefix":"\/api\/review\/rvw_x\/page\?u="/);
});

test('proxied navigation is anchored to the serving origin, not the base', () => {
  // `<base href>` points at the real site, so a root-relative proxy path would
  // resolve against it and send the frame to the site's own copy of that path —
  // off the proxy and back into the framing headers it exists to avoid.
  const out = rewriteHtml('<html><head></head><body></body></html>', {
    baseUrl: 'https://shop.example.com/',
    proxyPrefix: '/api/review/rvw_x/page?u=',
  });
  assert.match(out, /location\.origin\+C\.prefix/, 'must build an absolute URL on this origin');
});

test('a quote in the base URL is entity-encoded rather than ending the attribute', () => {
  const out = rewriteHtml('<html><head></head><body></body></html>', {
    baseUrl: 'https://shop.example.com/a"b',
    proxyPrefix: '/p?u=',
  });
  assert.match(out, /<base href="https:\/\/shop\.example\.com\/a&quot;b">/);
});

test('nothing embedded in the script can close the script element', () => {
  // The real danger of putting a value inside <script>: JSON.stringify leaves
  // `<` alone, so `</script>` would end the element and the rest would land in
  // the document as markup.
  const out = rewriteHtml('<html><head></head><body></body></html>', {
    baseUrl: 'https://shop.example.com/',
    proxyPrefix: '/p?u=</script><img src=x onerror=alert(1)>',
  });
  const script = out.slice(out.indexOf('<script data-site-tester-proxy>'));
  const body = script.slice(0, script.indexOf('</script>'));

  assert.doesNotMatch(body, /<\/script/i, 'the element must not be closed early');
  assert.doesNotMatch(out, /<img src=x onerror/, 'and nothing must escape into markup');
  assert.match(body, /\\u003C\/script>/, 'the angle bracket is escaped instead');
});

test('the script is appended even when there is no closing body', () => {
  const out = rewriteHtml('<html><head></head>', {
    baseUrl: 'https://shop.example.com/',
    proxyPrefix: '/p?u=',
  });
  assert.match(out, /data-site-tester-proxy/);
});

/* ---------------- Clearing the page's entry gates ---------------- */

// Compare's page pane asks for this and a review does not, which is the whole
// reason it is an option rather than always on. A reviewer is being shown the
// site as visitors meet it, cookie banner included. Compare is measuring a
// build against a design, and a currency modal is in neither.

test('the gate rule is injected only when asked for', () => {
  const args = { baseUrl: 'https://shop.example.com/', proxyPrefix: '/p?u=' };

  assert.doesNotMatch(rewriteHtml('<html><body></body></html>', args), /data-site-tester-gates/);
  assert.match(
    rewriteHtml('<html><body></body></html>', { ...args, hideGates: true }),
    /data-site-tester-gates/
  );
});

test('the gate rule runs before the navigation script, not after', () => {
  // It is the one that has to win. A site whose own script throws on the way
  // past should not take the gate rule down with it.
  const out = rewriteHtml('<html><body></body></html>', {
    baseUrl: 'https://shop.example.com/',
    proxyPrefix: '/p?u=',
    hideGates: true,
  });
  assert.ok(
    out.indexOf('data-site-tester-gates') < out.indexOf('data-site-tester-proxy'),
    'gates first'
  );
});

test('both scripts land inside the body, not after it', () => {
  const out = rewriteHtml('<html><head></head><body><p>hi</p></body></html>', {
    baseUrl: 'https://shop.example.com/',
    proxyPrefix: '/p?u=',
    hideGates: true,
  });
  const closed = out.indexOf('</body>');
  assert.ok(out.indexOf('data-site-tester-gates') < closed);
  assert.ok(out.indexOf('data-site-tester-proxy') < closed);
});

/* ---------------- Sites this cannot serve ---------------- */

test('a client-routed framework is recognised', () => {
  // These sites break in a way worth refusing rather than half-serving: their
  // router hands the original URL to history.pushState, which throws, and their
  // assets are requested from the wrong origin.
  const spa = [
    '<script>self.__next_f=[]</script>',
    '<script id="__NEXT_DATA__" type="application/json">{}</script>',
    '<div id="__next"></div>',
    '<script>window.__NUXT__={}</script>',
    '<script>window.__remixContext={}</script>',
    '<script>__sveltekit_1a2b3c={}</script>',
    '<app-root ng-version="17.0.0"></app-root>',
  ];
  for (const html of spa) assert.equal(looksClientRouted(html), true, html.slice(0, 40));
});

test('an ordinary server-rendered page is not mistaken for one', () => {
  const fine = [
    '<html><body><h1>Shop</h1><a href="/basket">Basket</a></body></html>',
    // WordPress, Shopify and the like: plenty of script, no client router.
    '<html><head><script src="/wp-includes/js/jquery.js"></script></head><body>hi</body></html>',
    '<html><body><div id="app"></div><script src="/bundle.js"></script></body></html>',
    '',
  ];
  for (const html of fine) assert.equal(looksClientRouted(html), false, html.slice(0, 40));
});

test('the refusal page names the site and stays self-contained', () => {
  const out = cannotProxyPage({ url: 'https://timeless.example.com/sofas' });
  assert.match(out, /timeless\.example\.com/);
  assert.match(out, /Comment/, 'it has to say what to do instead');
  assert.match(out, /frame-ancestors/, 'and how to fix it properly');
  // Served inside a frame with none of the app's CSS, so it carries its own.
  assert.doesNotMatch(out, /<link[^>]*stylesheet/i);
});

test('the refusal page escapes the host it was given', () => {
  const out = cannotProxyPage({ url: 'https://ok.example.com/' });
  assert.doesNotMatch(out, /<script>/i, 'nothing executable in a page about a failure');
});

test('history calls are made safe in the injected script', () => {
  // The SecurityError a client router triggers is unhandled otherwise, and
  // reaches the site's error boundary.
  const out = rewriteHtml('<html><head></head><body></body></html>', {
    baseUrl: 'https://shop.example.com/',
    proxyPrefix: '/p?u=',
  });
  assert.match(out, /pushState/);
  assert.match(out, /replaceState/);
  assert.match(out, /catch\(e\)\{try\{return f\.call\(history,s,t\)\}/);
});

test('a followed link tells the proxy which page it came from', () => {
  // Sent on as the Referer, so a site that redirects "back to where you were"
  // after a currency or language link does not fall back to its home page.
  const out = rewriteHtml('<html><head></head><body></body></html>', {
    baseUrl: 'https://shop.example.com/',
    proxyPrefix: '/api/review/rvw_x/page?u=',
  });
  assert.match(out, /'&r='\+encodeURIComponent\(document\.baseURI\)/);
});

test('the error page names the site and escapes what it is given', () => {
  const out = proxyErrorPage({
    url: 'https://shop.example.com/x',
    reason: 'the site keeps redirecting <script>alert(1)</script>',
  });
  assert.match(out, /This page could not be loaded/);
  assert.match(out, /<strong>shop\.example\.com<\/strong>/);
  assert.doesNotMatch(out, /<script>/i, 'nothing executable in a page about a failure');
  assert.match(proxyErrorPage({ url: 'not a url', reason: 'x' }), /<strong>The site<\/strong>/);
});

/* ---------------- The site's twins ---------------- */

test('the site with and without www. is the same site', () => {
  // Measured: a review of sofasbysaxon.com, which redirects every page to
  // www.sofasbysaxon.com, refused its own first page.
  assert.equal(resolveTarget('https://shop.example.com/', 'https://www.shop.example.com/sofas').href,
    'https://www.shop.example.com/sofas');
  assert.equal(resolveTarget('https://www.shop.example.com/', 'https://shop.example.com/sofas').href,
    'https://shop.example.com/sofas');
  assert.equal(landedOnSameOrigin('https://shop.example.com/', 'https://www.shop.example.com/'), true);
});

test('an http review may be upgraded to https, never the reverse', () => {
  assert.equal(landedOnSameOrigin('http://shop.example.com/', 'https://shop.example.com/'), true);
  assert.equal(landedOnSameOrigin('http://shop.example.com/', 'https://www.shop.example.com/'), true);
  assert.equal(landedOnSameOrigin('https://shop.example.com/', 'http://shop.example.com/'), false);
  assert.equal(landedOnSameOrigin('https://shop.example.com/', 'http://www.shop.example.com/'), false);
});

test('the twin rule widens nothing else', () => {
  // Each of these is a different server, and a share link must not reach it.
  for (const raw of [
    'https://admin.shop.example.com/',      // another subdomain
    'https://www.www.shop.example.com/',     // not a twin of a twin
    'https://shop.example.com.evil.test/',   // a lookalike
    'https://www.shop.example.com:8443/',    // another port
    'https://example.com/',                  // the parent domain
  ]) {
    assert.throws(() => resolveTarget('https://shop.example.com/', raw), InvalidTarget, raw);
  }
  // An address has no www. twin, and neither does a single label.
  assert.deepEqual([...siteOrigins('http://10.0.0.5/')], ['http://10.0.0.5', 'https://10.0.0.5']);
  assert.deepEqual([...siteOrigins('http://localhost:8080/')], ['http://localhost:8080']);
  // A port is kept, and an http review on a port is not assumed to have https.
  assert.deepEqual([...siteOrigins('http://shop.example.com:8080/')].sort(), [
    'http://shop.example.com:8080',
    'http://www.shop.example.com:8080',
  ]);
});

test('links and requests to the twin stay in the proxy', () => {
  const out = rewriteHtml('<html><head></head><body></body></html>', {
    baseUrl: 'https://www.shop.example.com/',
    proxyPrefix: '/api/review/rvw_x/page?u=',
    fetchPrefix: '/api/review/rvw_x/xhr?u=',
    siteOrigins: [...siteOrigins('https://shop.example.com/')],
  });
  const { XMLHttpRequest, sent } = runNetworkScript(out, { baseURI: 'https://www.shop.example.com/' });
  new XMLHttpRequest().open('GET', 'https://shop.example.com/api/cart');
  assert.equal(sent[0].url, viaProxy('https://shop.example.com/api/cart'));
  assert.match(out, /"origins":\["https:\/\/www\.shop\.example\.com","https:\/\/shop\.example\.com"/);
});

/* ---------------- A redirect to itself ---------------- */

const redirect = (status, location) => ({ status, headers: new Headers(location ? { location } : {}) });

test('a redirect to the very URL asked for is recognised', () => {
  // Measured: a site's stuck cache answering its homepage with a 301 to itself.
  const at = new URL('https://shop.example.com/');
  assert.equal(redirectsToItself(redirect(301, 'https://shop.example.com/'), at), true);
  assert.equal(redirectsToItself(redirect(302, '/'), at), true, 'relative counts');
  assert.equal(redirectsToItself(redirect(301, '/#top'), at), true, 'a fragment is the same page');
});

test('every other answer is not a redirect to itself', () => {
  const at = new URL('https://shop.example.com/');
  assert.equal(redirectsToItself(redirect(301, 'https://www.shop.example.com/'), at), false);
  assert.equal(redirectsToItself(redirect(302, '/?currency=GBP'), at), false);
  assert.equal(redirectsToItself(redirect(200, 'https://shop.example.com/'), at), false, 'not a redirect');
  assert.equal(redirectsToItself(redirect(301, null), at), false, 'no location');
});

/* ---------------- The page's own background requests ---------------- */

// Runs the injected network script against stand-ins for the browser APIs it
// wraps, and reports where each call was actually sent.
function runNetworkScript(html, { baseURI = 'https://shop.example.com/products/sofa', origin = 'http://127.0.0.1:3000' } = {}) {
  const start = html.indexOf('<script data-site-tester-network>');
  assert.ok(start !== -1, 'the network script must be injected');
  const src = html.slice(start + '<script data-site-tester-network>'.length, html.indexOf('</script>', start));
  const sent = [];
  function XMLHttpRequest() {}
  XMLHttpRequest.prototype.open = function (method, url) {
    this.sent = { via: 'xhr', method, url: String(url) };
    sent.push(this.sent);
  };
  const window = {
    URL,
    XMLHttpRequest,
    fetch(input, init) {
      sent.push({
        via: 'fetch',
        url: String(input),
        method: init && init.method,
        body: init && init.body,
        credentials: init && init.credentials,
      });
      return Promise.resolve('ok');
    },
    navigator: {
      sendBeacon(url) {
        sent.push({ via: 'beacon', url: String(url) });
        return true;
      },
    },
  };
  // A history whose calls throw when handed a URL on another origin, as the
  // browser's do for a document served from somewhere other than its <base>.
  const pushed = [];
  const history = {};
  for (const k of ['pushState', 'replaceState']) {
    history[k] = function (state, title, url) {
      if (url !== undefined && !String(url).startsWith(origin)) {
        throw new Error("SecurityError: Failed to execute '" + k + "' on 'History'");
      }
      pushed.push({ k, url });
    };
  }
  const context = vm.createContext({
    window,
    URL,
    XMLHttpRequest,
    navigator: window.navigator,
    document: { baseURI },
    location: { origin },
    history,
    Promise,
    Object,
    Array,
  });
  vm.runInContext(src, context);
  return { window, XMLHttpRequest, sent, history, pushed };
}

test('history calls are made safe from the head, before a framework starts', () => {
  // Measured: a Next.js router's replaceState threw before the end-of-body
  // guard had been installed.
  const { history, pushed } = runNetworkScript(withNetwork());
  assert.doesNotThrow(() =>
    history.replaceState({}, '', 'https://shop.example.com/api/review/rvw_x/page')
  );
  assert.deepEqual(pushed, [{ k: 'replaceState', url: undefined }], 'retried without the URL');
  history.pushState({}, '', 'http://127.0.0.1:3000/ok');
  assert.equal(pushed[1].url, 'http://127.0.0.1:3000/ok', 'a legal call is passed through as it was');
});

const withNetwork = (html = '<html><head></head><body></body></html>') =>
  rewriteHtml(html, {
    baseUrl: 'https://shop.example.com/products/sofa',
    proxyPrefix: '/api/review/rvw_x/page?u=',
    fetchPrefix: '/api/review/rvw_x/xhr?u=',
  });

const viaProxy = (abs) => 'http://127.0.0.1:3000/api/review/rvw_x/xhr?u=' + encodeURIComponent(abs);

test('the network script goes in the head, after <base>, and only when asked for', () => {
  const out = withNetwork('<html><head><script src="/site.js"></script></head><body></body></html>');
  const base = out.indexOf('<base ');
  const net = out.indexOf('<script data-site-tester-network>');
  assert.ok(base !== -1 && net > base, 'after <base>, so relative URLs resolve against the site');
  assert.ok(net < out.indexOf('/site.js'), "before the site's own scripts, so their first request is caught");
  // Compare's pane does not pass one, and keeps going straight to the site.
  assert.doesNotMatch(
    rewriteHtml('<html><head></head><body></body></html>', { baseUrl: 'https://shop.example.com/', proxyPrefix: '/p?u=' }),
    /data-site-tester-network/
  );
});

test('the site’s own XHR is sent through the proxy, resolved against the site', () => {
  // The measured failure: a cookie banner's Accept posting to a relative ajax
  // URL, which <base> resolves onto the real site — cross-origin, so blocked.
  const { XMLHttpRequest, sent } = runNetworkScript(withNetwork());
  new XMLHttpRequest().open('POST', '/module/lgcookieslaw/ajax?rand=1');
  new XMLHttpRequest().open('GET', 'https://shop.example.com/cart?x=1');
  assert.deepEqual(sent, [
    { via: 'xhr', method: 'POST', url: viaProxy('https://shop.example.com/module/lgcookieslaw/ajax?rand=1') },
    { via: 'xhr', method: 'GET', url: viaProxy('https://shop.example.com/cart?x=1') },
  ]);
});

test('fetch and sendBeacon to the site are sent through the proxy too', async () => {
  const { window, sent } = runNetworkScript(withNetwork());
  await window.fetch('/module/sd_partialform/ajax?ajax=1', { method: 'POST', body: 'a=1' });
  await window.fetch(new URL('https://shop.example.com/api/stock'));
  window.navigator.sendBeacon('/collect', 'x');
  assert.deepEqual(
    sent.map((s) => s.url),
    [
      viaProxy('https://shop.example.com/module/sd_partialform/ajax?ajax=1'),
      viaProxy('https://shop.example.com/api/stock'),
      viaProxy('https://shop.example.com/collect'),
    ]
  );
  assert.equal(sent[0].method, 'POST', 'the method survives');
  assert.equal(sent[0].body, 'a=1', 'and so does the body');
});

test('a fetch given a Request keeps its method and body on the proxy URL', async () => {
  const { window, sent } = runNetworkScript(withNetwork());
  await window.fetch(new Request('https://shop.example.com/basket/add', { method: 'POST', body: 'id=7' }));
  assert.equal(sent[0].url, viaProxy('https://shop.example.com/basket/add'));
  assert.equal(sent[0].method, 'POST');
  assert.equal(Buffer.from(sent[0].body).toString(), 'id=7');
});

test('rerouted requests carry the site’s cookies, others are not changed', async () => {
  // Where the frame is sandboxed the proxy is cross-origin to it, and without
  // credentials the cookies the proxy keeps for this review would stay behind.
  const { XMLHttpRequest, window, sent } = runNetworkScript(withNetwork());
  const mine = new XMLHttpRequest();
  mine.open('POST', '/module/lgcookieslaw/ajax');
  const theirs = new XMLHttpRequest();
  theirs.open('GET', 'https://widgets.example.net/api');
  await window.fetch('/basket', { method: 'POST', credentials: 'omit' });
  await window.fetch(new Request('https://shop.example.com/stock'));
  await window.fetch('https://widgets.example.net/api', { credentials: 'omit' });

  assert.equal(mine.withCredentials, true);
  assert.equal(theirs.withCredentials, undefined, 'a third party is not ours to change');
  assert.deepEqual(
    sent.filter((s) => s.via === 'fetch').map((s) => s.credentials),
    ['include', 'include', 'omit']
  );
});

test('requests to anywhere else are left alone', () => {
  // A third-party widget calling its own API was never ours to proxy, and a
  // call to the proxy itself must not be wrapped twice.
  const { XMLHttpRequest, window, sent } = runNetworkScript(withNetwork());
  new XMLHttpRequest().open('GET', 'https://widgets.example.net/api');
  new XMLHttpRequest().open('GET', 'http://shop.example.com/plain-http');
  window.fetch('http://127.0.0.1:3000/api/review/rvw_x/xhr?u=x');
  assert.deepEqual(
    sent.map((s) => s.url),
    [
      'https://widgets.example.net/api',
      'http://shop.example.com/plain-http',
      'http://127.0.0.1:3000/api/review/rvw_x/xhr?u=x',
    ]
  );
});

/* ---------------- Telling the review page where the frame is ---------------- */

// Runs the where-script against a document whose <base> is the real page, and
// collects what it tells the page above.
function runWhere(baseURI) {
  const out = rewriteHtml('<html><head></head><body></body></html>', {
    baseUrl: baseURI,
    proxyPrefix: '/api/review/rvw_x/page?u=',
    fetchPrefix: '/api/review/rvw_x/xhr?u=',
    announce: true,
  });
  const start = out.indexOf('<script data-site-tester-where>');
  assert.ok(start !== -1, 'the where-script must be injected');
  const src = out.slice(start + '<script data-site-tester-where>'.length, out.indexOf('</script>', start));
  const told = [];
  const listeners = {};
  vm.runInContext(
    src,
    vm.createContext({
      document: { baseURI },
      parent: { postMessage: (m, to) => told.push({ m, to }) },
      addEventListener: (type, fn) => (listeners[type] = fn),
      URL,
      URLSearchParams,
    })
  );
  return { told, listeners };
}

test('the frame tells the review page the real page it is on, not its own address', () => {
  // The measured failure: browse to a category, switch to Comment, and land
  // back on the review's own page, because this proxy told the page nothing.
  const { told } = runWhere('https://shop.example.com/footstools?colour=red');
  // Field by field: the message was built in another realm.
  assert.equal(told[0].m.source, 'site-tester-siteproxy', 'the message the review page listens for');
  assert.equal(told[0].m.path, '/footstools?colour=red');
});

test('the frame drops tracking parameters, and answers when asked', () => {
  const { told, listeners } = runWhere('https://shop.example.com/sofas?_gl=1*abc&utm_source=x&page=2');
  assert.equal(told[0].m.path, '/sofas?page=2');
  // Said again on load, and on request — one message can be missed.
  assert.equal(typeof listeners.load, 'function');
  listeners.message({ data: 'site-tester-siteproxy:where' });
  listeners.message({ data: 'something else' });
  assert.equal(told.length, 2, 'answers the question, ignores anything else');
});

test('the where-script is only added when asked for', () => {
  assert.doesNotMatch(withNetwork(), /data-site-tester-where/);
});

/* ---------------- Stand-ins for a sandboxed frame ---------------- */

// Runs the stand-in script against a document and window whose cookie and
// storage either throw, as in a frame without allow-same-origin, or work.
function runStandIns(html, { sandboxed }) {
  const start = html.indexOf('<script data-site-tester-standins>');
  assert.ok(start !== -1, 'the stand-in script must be injected');
  const src = html.slice(start + '<script data-site-tester-standins>'.length, html.indexOf('</script>', start));
  const denied = () => {
    throw new Error("SecurityError: The document is sandboxed and lacks the 'allow-same-origin' flag.");
  };
  const realStore = { getItem: () => 'real' };
  // A real document.cookie lives on Document.prototype; this one records what
  // is written to it, as the browser would receive it.
  const written = [];
  class Document {}
  Object.defineProperty(Document.prototype, 'cookie', {
    configurable: true,
    get: sandboxed ? denied : () => 'real=1',
    set: sandboxed ? denied : (v) => written.push(v),
  });
  const document = new Document();
  const window = {};
  for (const n of ['localStorage', 'sessionStorage']) {
    Object.defineProperty(window, n, { configurable: true, get: sandboxed ? denied : () => realStore });
  }
  const posted = [];
  window.fetch = (url, init) => {
    posted.push({ url, ...init });
    return Promise.resolve();
  };
  const location = { protocol: 'http:', hostname: '127.0.0.1', origin: 'http://127.0.0.1:3000' };
  vm.runInContext(src, vm.createContext({ document, Document, window, location, Object, Date, String }));
  return { document, window, realStore, written, posted };
}

const withStandIns = (cookies) =>
  rewriteHtml('<html><head><script src="/app.js"></script></head><body></body></html>', {
    baseUrl: 'https://shop.example.com/',
    proxyPrefix: '/api/review/rvw_x/page?u=',
    fetchPrefix: '/api/review/rvw_x/xhr?u=',
    standIns: { cookies, path: '/api/review/rvw_x/' },
  });

test('the stand-ins go first in the head, and only when asked for', () => {
  const out = withStandIns('');
  const stand = out.indexOf('<script data-site-tester-standins>');
  assert.ok(stand > out.indexOf('<base '), 'after <base>');
  assert.ok(stand < out.indexOf('<script data-site-tester-network>'), 'before the network script');
  assert.ok(stand < out.indexOf('/app.js'), "before the site's own scripts");
  assert.doesNotMatch(withNetwork(), /data-site-tester-standins/);
});

test('in a sandboxed frame, cookies start from the site’s own and can be changed', () => {
  // The measured failure: a Next.js shop read document.cookie as it started,
  // the read threw, and the page rendered nothing.
  const { document } = runStandIns(withStandIns('consent=1; currency=GBP'), { sandboxed: true });
  assert.equal(document.cookie, 'consent=1; currency=GBP');
  document.cookie = 'basket=7; Path=/; SameSite=Lax';
  assert.equal(document.cookie, 'consent=1; currency=GBP; basket=7');
  document.cookie = 'currency=EUR';
  assert.match(document.cookie, /currency=EUR/);
  // Deleted the two ways a site deletes one.
  document.cookie = 'basket=; Max-Age=0';
  document.cookie = 'consent=; expires=Thu, 01 Jan 1970 00:00:00 GMT';
  assert.equal(document.cookie, 'currency=EUR');
  // Not a cookie at all: ignored rather than stored under an empty name.
  document.cookie = 'nonsense';
  assert.equal(document.cookie, 'currency=EUR');
});

test('in a sandboxed frame, storage works for the life of the page', () => {
  const { window } = runStandIns(withStandIns(''), { sandboxed: true });
  for (const n of ['localStorage', 'sessionStorage']) {
    const s = window[n];
    assert.equal(s.getItem('x'), null);
    s.setItem('x', 5);
    assert.equal(s.getItem('x'), '5', 'stored as a string, as the real one does');
    assert.equal(s.length, 1);
    assert.equal(s.key(0), 'x');
    assert.equal(s.key(1), null);
    assert.equal(s.getItem('hasOwnProperty'), null, 'a key named like a built-in is still absent');
    s.removeItem('x');
    assert.equal(s.length, 0);
    s.setItem('a', '1');
    s.clear();
    assert.equal(s.getItem('a'), null);
  }
  assert.notEqual(window.localStorage, window.sessionStorage, 'two separate stores');
});

test('in a sandboxed frame, a cookie a script sets is posted to be made real', () => {
  // The stand-in lasts only as long as the page, so each write goes to /cookie,
  // which sets it for real and the next page through the proxy is sent it.
  const { document, posted } = runStandIns(withStandIns(''), { sandboxed: true });
  document.cookie = 'cookie_consent=true; expires=Sat, 02 Oct 2027 09:19:10 GMT; path=/; SameSite=Lax';
  document.cookie = 'nonsense';
  assert.equal(posted.length, 1, 'only a real cookie is sent');
  assert.equal(posted[0].url, 'http://127.0.0.1:3000/api/review/rvw_x/cookie');
  assert.equal(posted[0].method, 'POST');
  assert.equal(posted[0].credentials, 'include', 'so the Set-Cookie it answers with sticks');
  assert.match(posted[0].body, /^cookie_consent=true;/);
});

test('a frame whose cookie and storage work keeps them, with cookie writes rescoped', () => {
  // The measured failure: a consent banner setting `path=/; SameSite=Lax` from
  // inside a frame on another site, which the browser refused every time.
  const { document, window, realStore, written, posted } = runStandIns(withStandIns('consent=1'), {
    sandboxed: false,
  });
  assert.equal(document.cookie, 'real=1', 'the real cookie is read, not the seed');
  assert.equal(window.localStorage, realStore);
  assert.equal(window.sessionStorage, realStore);

  document.cookie =
    'cookie_consent=true; expires=Sat, 02 Oct 2027 09:19:10 GMT; path=/; domain=.shop.example.com; SameSite=Lax; Secure';
  assert.equal(
    written[0],
    'cookie_consent=true; expires=Sat, 02 Oct 2027 09:19:10 GMT; Path=/api/review/rvw_x/; SameSite=None; Secure; Partitioned'
  );
  // A deletion stays a deletion.
  document.cookie = 'cookie_consent=; Max-Age=0; path=/';
  assert.equal(written[1], 'cookie_consent=; Max-Age=0; Path=/api/review/rvw_x/; SameSite=None; Secure; Partitioned');
  assert.equal(posted.length, 0, 'a real cookie needs no help from the server');
});

test('nothing in the seeded cookies can close the script element', () => {
  const out = withStandIns('x=</script><img src=x onerror=alert(1)>');
  const script = out.slice(out.indexOf('<script data-site-tester-standins>'));
  assert.doesNotMatch(script.slice(0, script.indexOf('</script>')), /<\/script/i);
  assert.doesNotMatch(out, /<img src=x onerror/);
});

/* ---------------- Where it is served from ---------------- */

test('the proxy origin is never the app’s own', () => {
  // Sharing the app's origin would let the reviewed site's scripts reach this
  // API with a signed-in admin's cookies, so the caller must get null and drop
  // allow-same-origin rather than a same-origin answer.
  assert.equal(proxyOrigin('http://localhost:3000', 'http://localhost:3000'), null);
  assert.equal(proxyOrigin('http://localhost:3000', 'nonsense'), null);
});

test('a configured proxy origin is used as given', () => {
  assert.equal(
    proxyOrigin('https://qa.example.com', 'https://review-proxy.example.com'),
    'https://review-proxy.example.com'
  );
});

test('localhost and 127.0.0.1 stand in for each other in development', () => {
  // Different origins, same process — so no second server is needed to get the
  // isolation this depends on.
  assert.equal(proxyOrigin('http://localhost:3000', ''), 'http://127.0.0.1:3000');
  assert.equal(proxyOrigin('http://127.0.0.1:3000', ''), 'http://localhost:3000');
  assert.equal(proxyOrigin('http://localhost:4000', ''), 'http://127.0.0.1:4000');
});

test('any other host has no automatic second origin', () => {
  // Deployed anywhere real, PROXY_ORIGIN has to be set deliberately — guessing
  // a hostname would be guessing at somebody's DNS.
  assert.equal(proxyOrigin('https://qa.example.com', ''), null);
});

/* ---------------- Opened anywhere but the frame ---------------- */

test('the app’s own host never keeps a real origin', () => {
  // A link to /api/review/<token>/page on the app's host would otherwise run
  // the reviewed site's scripts as this app, with the session of whoever opened it.
  const proxy = 'https://review-proxy.example.com';
  assert.equal(mayKeepOrigin({ requestOrigin: 'https://qa.example.com', fetchDest: 'iframe', configured: proxy }), false);
  assert.equal(mayKeepOrigin({ requestOrigin: 'https://qa.example.com', fetchDest: 'iframe', configured: '' }), false);
});

test('the configured proxy host keeps its origin inside a frame', () => {
  const proxy = 'https://review-proxy.example.com';
  assert.equal(mayKeepOrigin({ requestOrigin: proxy, fetchDest: 'iframe', configured: proxy }), true);
  // Behind TLS termination the scheme seen here can differ; the host decides.
  assert.equal(mayKeepOrigin({ requestOrigin: 'http://review-proxy.example.com', fetchDest: 'iframe', configured: proxy }), true);
  // An old browser sends no Sec-Fetch-Dest, and is judged on the host alone.
  assert.equal(mayKeepOrigin({ requestOrigin: proxy, fetchDest: undefined, configured: proxy }), true);
});

test('opened as a page rather than framed, it is sandboxed even on the proxy host', () => {
  const proxy = 'https://review-proxy.example.com';
  for (const dest of ['document', 'object', 'embed', 'Document']) {
    assert.equal(mayKeepOrigin({ requestOrigin: proxy, fetchDest: dest, configured: proxy }), false, dest);
  }
});

test('development keeps the loopback swap working', () => {
  for (const origin of ['http://localhost:3000', 'http://127.0.0.1:3000']) {
    assert.equal(mayKeepOrigin({ requestOrigin: origin, fetchDest: 'iframe', configured: '' }), true, origin);
    assert.equal(mayKeepOrigin({ requestOrigin: origin, fetchDest: 'document', configured: '' }), false, origin);
  }
  assert.equal(mayKeepOrigin({ requestOrigin: 'not a url', fetchDest: 'iframe', configured: '' }), false);
});

test('the sandbox grants what the review frame grants, and never same-origin', () => {
  assert.match(PROXIED_SANDBOX, /^sandbox /);
  for (const right of ['allow-scripts', 'allow-forms', 'allow-popups', 'allow-downloads']) {
    assert.ok(PROXIED_SANDBOX.includes(right), right);
  }
  assert.equal(PROXIED_SANDBOX.includes('allow-same-origin'), false);
});
