// The page auth gate (Next 16 "proxy" convention — what used to be middleware.ts).
//
// Express used to do this: it sat in front of the static HTML and, for a GET
// that wanted HTML with no valid session, redirected to /setup or /login. Now
// that Next serves the pages, Express never sees those requests — so the gate
// moves here, and asks the API the same question it always answered.
//
// Deliberately not a security boundary. Every byte of data still comes from
// /api/*, which Express gates on its own with the session cookie; a request that
// slipped past this would find nothing but 401s. What this buys is the thing the
// redirect always bought: you land on the login page instead of on a dashboard
// that fails to fill in.

import { NextResponse, type NextRequest } from 'next/server';

const API_ORIGIN = process.env.API_ORIGIN || 'http://127.0.0.1:3001';

// Reachable without a session. `/review` is the guest side — the token in its
// query string is the whole credential, and /api/review/:token checks it.
// `/reset-password` is the same shape: the token in its query string came from
// an email, and /api/auth/reset is what checks it.
const PUBLIC_PAGES = new Set(['/login', '/setup', '/review', '/reset-password']);

// The pages that used to sit behind the Express gate, and the only ones this
// redirects. Everything else — assets, /api, the proxy host — is left alone.
const GATED_PAGES = new Set(['/', '/dashboard', '/compare', '/guide']);

// A review's page is served from a hostname of its own — `<key>.localhost:3000`
// — so that a site refusing to be framed can still be browsed live, and so that
// a client-routed site sees the path it expects. Every request on such a host
// belongs to the proxy, whatever its path.
//
// Recognised by shape rather than by a configured domain, so this needs no
// setup in development and works with a wildcard domain in production. The API
// looks the key up and refuses an unknown one, so this is only routing — see
// lib/siteproxy.js, which is the authority.
const PROXY_HOST_RE = /^([a-z0-9]{24})\./;

export default async function proxy(req: NextRequest) {
  const { pathname, search } = req.nextUrl;

  const proxied = PROXY_HOST_RE.exec((req.headers.get('host') || '').toLowerCase());
  if (proxied) {
    // Tell the API which host and scheme the browser actually used. Rewriting
    // dials API_ORIGIN, so without this Express sees `127.0.0.1:3001` over http
    // and decides the connection cannot carry `Secure` cookies — which silently
    // strips `Partitioned` off every cookie the proxied site sets, and a site
    // whose cookies do not stick forgets the visitor's choices. Measured on a
    // currency picker that reopened after every selection.
    const headers = new Headers(req.headers);
    headers.set('x-forwarded-host', req.headers.get('host') || '');
    headers.set(
      'x-forwarded-proto',
      req.headers.get('x-forwarded-proto') || req.nextUrl.protocol.replace(':', '')
    );
    return NextResponse.rewrite(
      new URL(`${API_ORIGIN}/api/site-proxy/${proxied[1]}${pathname}${search}`),
      { request: { headers } }
    );
  }

  if (PUBLIC_PAGES.has(pathname)) return NextResponse.next();
  // Only the pages the Express gate used to cover. The matcher now has to see
  // every request so the host check above can run, so everything else is waved
  // through here instead.
  if (!GATED_PAGES.has(pathname)) return NextResponse.next();

  let user = null;
  let needsSetup = false;
  let hiddenMenu: string[] = [];
  let permissions: string[] = [];
  try {
    const r = await fetch(`${API_ORIGIN}/api/auth/status`, {
      headers: { cookie: req.headers.get('cookie') || '' },
      cache: 'no-store',
    });
    const data = await r.json();
    user = data.user;
    needsSetup = data.needsSetup;
    hiddenMenu = Array.isArray(data.hiddenMenu) ? data.hiddenMenu : [];
    permissions = Array.isArray(data.permissions) ? data.permissions : [];
  } catch {
    // The API is down or still starting. Serve the page rather than bouncing
    // somebody to a login screen that cannot work either — the page's own
    // fetches will surface the outage honestly.
    return NextResponse.next();
  }

  if (!user) return NextResponse.redirect(new URL(needsSetup ? '/setup' : '/login', req.url));

  // /compare is the one gated page that is not everybody's. It has to be given
  // to an account, it can be switched off install-wide, and unlike a dashboard
  // panel it is a route — so the sidebar dropping the link is not enough on its
  // own; this is what a typed URL or an old bookmark meets.
  //
  // `permissions` already reads as every area for a super admin, so the role
  // needs no mention here. Still not the security boundary: /api/autocompare and
  // friends refuse the calls anyway (see lib/features.js). This is so you land
  // on the dashboard instead of on a page that can only fill in with errors.
  if (pathname === '/compare' && (hiddenMenu.includes('compare') || !permissions.includes('compare'))) {
    return NextResponse.redirect(new URL('/dashboard', req.url));
  }

  return NextResponse.next();
}

export const config = {
  // Everything, because the host check has to run on every request: on a
  // review's proxy hostname *all* paths belong to the proxied site, including
  // the ones this app would otherwise own. The handler returns immediately for
  // ordinary hosts, and only /, /dashboard and /compare are ever gated.
  matcher: ['/:path*'],
};
