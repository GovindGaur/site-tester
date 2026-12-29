// The Failed pages tab, grouped: one row per *way* a page failed, not per page.
//
// A failed page's issue key is `load|<page>` and says nothing about the kind of
// failure — the kind lives only in the detail, which is either `HTTP status 404`
// or Playwright's navigation error verbatim (`page.goto: net::ERR_… at <url>`
// followed by a multi-line, ANSI-coloured call log). So the check is read from
// the detail here, at display time, and the key is left alone: rewriting stored
// keys would make every failed page already in the database read as fixed and
// then as new (see the note by AUDIT_TYPES in server.js).
//
// The split that matters most is between a fault on the site and a fault in the
// crawl. A 404 is the site's to fix. `ERR_NETWORK_IO_SUSPENDED` is the machine
// running the crawl going to sleep, and `ERR_INTERNET_DISCONNECTED` is its Wi-Fi
// dropping — the site was never asked. Listing the two together tells a client
// their site is broken in a way it is not.

/**
 * Chromium network errors that describe the crawler's own connection rather than
 * the site. Named one by one, not matched by pattern, for the same reason as
 * BROWSER_POLICY_NOISE in lib/tester.js: a pattern broad enough to catch these
 * would also swallow `ERR_CONNECTION_REFUSED`, which is the server's doing.
 *
 * `ERR_NAME_NOT_RESOLVED` is here because a crawl only follows links on the site
 * it started from: a lookup that fails for some of its pages while the rest
 * resolve is the crawler's DNS failing, not the domain. The copy still says to
 * re-run before concluding either way.
 */
export const CRAWL_CONNECTION_ERRORS = new Set([
  'ERR_NETWORK_IO_SUSPENDED',
  'ERR_INTERNET_DISCONNECTED',
  'ERR_NAME_NOT_RESOLVED',
  'ERR_NETWORK_CHANGED',
]);

// Playwright paints its call log with terminal colour codes.
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;]*m/g;

/**
 * A failed page's detail as a person should read it: the error line alone, with
 * the colour codes and the "Call log:" block after it removed. The call log is
 * Playwright narrating its own steps, and it repeats the URL the row already
 * shows.
 */
export function cleanLoadDetail(detail) {
  const text = String(detail || '').replace(ANSI, '');
  const cut = text.indexOf('\nCall log:');
  return (cut >= 0 ? text.slice(0, cut) : text).trim();
}

/** The check a failed page belongs to. Every page lands in one; none is dropped. */
export function loadIdOf(issue) {
  const detail = String((issue && issue.detail) || '');
  const status = /^HTTP status (\d{3})\b/.exec(detail);
  if (status) return `load:http-${status[1]}`;
  if (/Timeout \d+ms exceeded/.test(detail)) return 'load:timeout';
  const net = /net::(ERR_[A-Z0-9_]+)/.exec(detail);
  if (net) {
    if (CRAWL_CONNECTION_ERRORS.has(net[1])) return 'load:crawl-connection';
    return `load:net-${net[1].slice(4).toLowerCase().replace(/_/g, '-')}`;
  }
  return 'load:unknown';
}

const LINKERS =
  'The Site audit tab lists the pages that link here under "link to a page that is broken".';

/** An HTTP status's entry. Written per class, with the codes that mean something specific named. */
function httpEntry(code) {
  const n = Number(code);
  if (n === 404 || n === 410) {
    const gone = n === 410;
    return {
      name: gone ? 'Gone (HTTP 410)' : 'Not found (HTTP 404)',
      severity: gone ? 'warning' : 'critical',
      category: 'Server response',
      one: `1 page ${gone ? 'is gone' : 'is not found'} (HTTP ${n})`,
      many: `{n} pages ${gone ? 'are gone' : 'are not found'} (HTTP ${n})`,
      why: gone
        ? 'The server says this address was removed on purpose. Anyone following a link here lands on an error, and search engines drop it from the index.'
        : 'The server answers this address with "not found". Anyone following a link or a search result here lands on an error page, and search engines drop the address from the index.',
      impact: 'Dead end for visitors',
      fix: gone
        ? `If the removal was intended, take out the links that still point here. If not, restore the page. ${LINKERS}`
        : `Restore the page, or 301-redirect the address to its closest replacement, and fix the links pointing at it. ${LINKERS}`,
    };
  }
  if (n === 429) {
    return {
      name: 'Rate-limited (HTTP 429)',
      severity: 'notice',
      category: 'This crawl',
      one: '1 page was rate-limited during the crawl (HTTP 429)',
      many: '{n} pages were rate-limited during the crawl (HTTP 429)',
      why: 'The server told the crawler it was asking too fast and refused these requests. Visitors are not affected; the crawl simply did not get to see these pages.',
      impact: 'Not checked this crawl',
      fix: 'Lower the crawl speed, or allow-list the crawler in the firewall or CDN, then run again.',
    };
  }
  if (n >= 500) {
    return {
      name: `Server error (HTTP ${n})`,
      severity: 'critical',
      category: 'Server response',
      one: `1 page answers with a server error (HTTP ${n})`,
      many: `{n} pages answer with a server error (HTTP ${n})`,
      why: 'The server failed while building the page. Visitors see an error instead of the content, and if it persists search engines stop crawling the address.',
      impact: 'Page is down',
      fix: "Check the server's error log for these addresses at the time of the crawl. If the error does not reproduce, it was load or a deploy during the crawl — run again to confirm.",
    };
  }
  if (n === 401 || n === 403) {
    return {
      name: `Access denied (HTTP ${n})`,
      severity: 'warning',
      category: 'Server response',
      one: `1 page refuses access (HTTP ${n})`,
      many: `{n} pages refuse access (HTTP ${n})`,
      why: 'The server refused to show these pages without a login or permission. Fine for a members area; a problem if they are meant to be public, or are linked from public pages.',
      impact: 'Blocked for visitors',
      fix: `If the pages should be public, fix the permission rule. If they are private, stop linking to them from public pages. ${LINKERS}`,
    };
  }
  return {
    name: `Refused (HTTP ${n})`,
    severity: 'warning',
    category: 'Server response',
    one: `1 page is refused (HTTP ${n})`,
    many: `{n} pages are refused (HTTP ${n})`,
    why: `The server answered these addresses with HTTP ${n}, a client error, instead of the page.`,
    impact: 'Page not shown',
    fix: `Open one of the addresses in a browser to see what the server says, then fix the rule or the link that produces it. ${LINKERS}`,
  };
}

const ENTRIES = {
  'load:timeout': {
    name: 'Timed out',
    severity: 'warning',
    category: 'Reachability',
    one: '1 page did not finish loading in time',
    many: '{n} pages did not finish loading in time',
    why: 'The page had not loaded when the crawler gave up waiting. A visitor on a slow connection is likely to give up sooner.',
    impact: 'Too slow to load',
    fix: 'Open the page and check what holds it up — a slow server response, or a script or embed that never finishes. If it loads fine now, it was a slow moment during the crawl.',
  },
  'load:crawl-connection': {
    name: 'Not reached during this crawl',
    severity: 'notice',
    category: 'This crawl',
    one: '1 page was not reached — the crawler lost its connection',
    many: '{n} pages were not reached — the crawler lost its connection',
    why: "The crawler's own connection dropped while these were being fetched — the computer went to sleep, lost Wi-Fi, or its DNS lookups failed. The site was never asked, so nothing here says the site is broken.",
    impact: 'Nothing to fix on the site',
    fix: 'Run the crawl again on a stable connection, with the machine kept awake. If the same pages fail again, the site really is unreachable at those addresses.',
  },
  // A kind this file has not been taught. Still a row of its own rather than
  // vanishing, with no invented consequence — the same policy as fallback() in
  // lib/seorules.js, which is why impact and fix are empty.
  'load:unknown': {
    name: 'Did not load',
    severity: 'warning',
    category: 'Reachability',
    one: '1 page did not load',
    many: '{n} pages did not load',
    why: 'The crawler could not load these pages, and the error it got is not one this tool recognises. Each page in the list carries the exact message.',
    impact: '',
    fix: '',
    unclassified: true,
  },
};

const NET_NAMES = {
  'too-many-redirects': 'Redirect loop',
  'connection-refused': 'Connection refused',
  'connection-reset': 'Connection reset',
  'connection-timed-out': 'Connection timed out',
  'cert-authority-invalid': 'Untrusted certificate',
  'cert-date-invalid': 'Expired certificate',
  'ssl-protocol-error': 'Secure connection failed',
  aborted: 'Load aborted',
};

function netEntry(slug) {
  const code = 'ERR_' + slug.toUpperCase().replace(/-/g, '_');
  const known = NET_NAMES[slug];
  const said = known ? `${known.toLowerCase()} (${code})` : code;
  return {
    name: known || `Could not load (${code})`,
    severity: 'critical',
    category: 'Reachability',
    one: `1 page could not be loaded — ${said}`,
    many: `{n} pages could not be loaded — ${said}`,
    why: `The browser could not get the page at all and reported ${code}. That comes from the connection to the server — its address, its certificate or its redirects — rather than from the page's content.`,
    impact: 'Page unreachable',
    fix:
      slug === 'too-many-redirects'
        ? 'These addresses redirect in a loop. Follow the chain (curl -IL <address>) and break the cycle in the redirect rules.'
        : 'Open one of the addresses in a browser to see the same error, then fix it at the server, certificate or DNS. If it opens fine, it was a moment during the crawl — run again.',
  };
}

export function loadRuleFor(id) {
  if (ENTRIES[id]) return ENTRIES[id];
  const http = /^load:http-(\d{3})$/.exec(id);
  if (http) return httpEntry(http[1]);
  const net = /^load:net-([a-z0-9-]+)$/.exec(id);
  if (net) return netEntry(net[1]);
  return ENTRIES['load:unknown'];
}

export const LOAD_CATALOGUE = {
  idOf: loadIdOf,
  ruleFor: loadRuleFor,
  categories: ['Server response', 'Reachability', 'This crawl'],
};
