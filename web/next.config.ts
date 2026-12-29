import type { NextConfig } from 'next';

// Where the Express API listens. It is an internal address — the browser never
// sees it, because Next proxies /api/* to it from this app's own origin, which
// is what keeps the session cookie working.
//
// IMPORTANT: rewrites are compiled into the build (routes-manifest.json), not
// read when the server starts. Setting API_ORIGIN or API_PORT at runtime alone
// does nothing — the proxy will still dial whatever was baked in and answer 500.
// Change it before `npm run build`, or leave the default and let the API keep
// port 3001, which is internal and has no reason to move.
const API_ORIGIN = process.env.API_ORIGIN || 'http://127.0.0.1:3001';

const nextConfig: NextConfig = {
  // Overridable so a second server can run from this folder without sharing a
  // build directory with the one you are working in. scripts/guide-screenshots.mjs
  // is the caller: it starts its own `next dev` against a demo database, and two
  // dev servers writing one .next folder corrupt each other's output.
  distDir: process.env.NEXT_DIST_DIR || '.next',

  // Every page is a Next route: /dashboard, /login, /review — no .html anywhere,
  // on disk or in a URL. Next serves them; Express serves only the API.
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${API_ORIGIN}/api/:path*` }];
  },

  experimental: {
    // Matches express.json({ limit: '50mb' }) in server.js. The live tester POSTs
    // a whole crawl's results to /api/report.xlsx to build the workbook, and that
    // body is routinely tens of megabytes. Next's proxy caps request bodies at
    // 10MB by default and answers 500 past it — measured, not assumed.
    proxyClientMaxBodySize: '50mb',

    // Next's proxy aborts an upstream request after 30 seconds when this is
    // unset (see proxyTimeout in next/dist/server/lib/router-utils/proxy-request.js,
    // which reads `proxyTimeout || 30000`). Several routes here are legitimately
    // slower than that, because they drive a headless browser:
    //
    //   GET /api/screenshot   38.5s measured on a 1920x11752 page, idle — and
    //                         longer while a comparison runs, because both share
    //                         one Chromium (lib/screenshot.js getBrowser)
    //   GET /api/*report.xlsx a workbook with a screenshot embedded per section
    //
    // Past the cap Next destroys the socket mid-response, and both ends report
    // it as a network fault rather than a timeout: the browser gets a 500, the
    // terminal gets `Failed to proxy … socket hang up ECONNRESET`, and the work
    // the API was doing completes into a socket nobody is holding. Reproduced
    // against a stand-in upstream: a 60s response aborted at 30.016s, exactly.
    //
    // This is why /api/autocompare answers with an id and is polled — see the
    // note above it in server.js. That route no longer needs the allowance;
    // the ones above still do, because a screenshot is one response or none.
    //
    // Five minutes, to agree with Node's own default requestTimeout on the
    // Express side. Deliberately not `null` (which disables the timeout): a
    // capture that genuinely wedges should end as an error, not hang the tab.
    proxyTimeout: 300_000,
  },

  // Response compression buffers a text/event-stream: the live run log arrived
  // in one burst at the end of the crawl instead of line by line. Measured, then
  // turned off — this app's own assets are already small and served locally.
  compress: false,

  // Do not normalise trailing slashes. This app's own URLs never have one, so
  // it changes nothing here — but a review's proxy host serves somebody else's
  // site, and *their* trailing slashes are not ours to reinterpret.
  //
  // Measured: timeless.simuldigital.agency answers `/us` with a 308 to `/us/`
  // and `/us/` with a 200. With this off, Next stripped the slash back off on
  // the way in, so the proxy asked for `/us`, got the 308, sent the browser to
  // `/us/`, and went round again — an infinite redirect the reviewer saw as a
  // blank page. See lib/siteproxy.js and web/proxy.ts.
  skipTrailingSlashRedirect: true,

  // Next 16 writes AGENTS.md/CLAUDE.md into the project on build otherwise.
  agentRules: false,

  // There is a lockfile here and another in the parent (the Express app), so say
  // which one is this project's rather than let Next guess.
  turbopack: { root: process.cwd() },
};

export default nextConfig;
