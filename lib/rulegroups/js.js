// The JS errors tab, grouped: one row per *kind* of error rather than one per
// page it was seen on.
//
// A JS error's key is `js|<page>|<message>`, where the message has already been
// through stableMessage() in lib/issues.js — bundle hashes, `:line:col` and long
// numbers masked — so the same error on two pages is the same string. That alone
// collapses a crawl's hundreds of rows into a few dozen. This file goes one step
// further and folds messages that are the same fault said differently into one
// check: "Failed to load resource: … status of 400 ()" and "… status of 400 (Bad
// Request)" are one row, and so is every "… Failed to fetch" whatever the script
// that logged it prefixed it with.
//
// Messages are open-ended — the page's own scripts write them — so no list can
// be complete. A message matching none of the classes below gets a check of its
// own, named after the message and identified by a hash of it. It is never
// dropped, and it never borrows another check's advice: its impact and fix are
// empty, which the table shows as "not known", because anything written there
// would be invented.
//
// Ids are short and made of [a-z0-9:_.-] only. A check id is a URL path segment
// (the ClickUp route), half of a database key, and a download filename, and a
// 200-character error message is none of those things.
import { createHash } from 'node:crypto';

import { keyTail } from '../issues.js';
import { CRAWL_CONNECTION_ERRORS } from './load.js';

const slug = (s, max = 32) =>
  String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9_.-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max) || 'x';

const hash8 = (s) => createHash('sha1').update(String(s)).digest('hex').slice(0, 8);

/** The message a JS error issue carries — the stabilised one in its key where possible. */
export function jsMessageOf(issue) {
  const tail = keyTail(issue);
  if (tail != null) return tail;
  // A key keyTail cannot place. The detail is the raw message; close enough to
  // classify, and the hash below still keeps it in a group of its own.
  return String((issue && issue.detail) || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
}

/**
 * The classes, in the order they are tried. Each turns a message into an id, or
 * returns null to let the next one try. Order matters where two could match:
 * "Failed to load resource: net::ERR_…" is a network error, not a failed fetch.
 */
// Shared by the classes and by the entries that read the same message back.
const FAILED_TO_EXECUTE = /Failed to execute '([^']+)' on '([^']+)'/;
const NOT_DEFINED = /([A-Za-z_$][\w$.]*) is not defined/;

const CLASSES = [
  (m) => {
    const x = /Failed to load resource: the server responded with a status of (\d{3})/.exec(m);
    return x ? `js:http-${x[1]}` : null;
  },
  (m) => {
    const x = /Failed to load resource: net::(ERR_[A-Z0-9_]+)/.exec(m);
    if (!x) return null;
    return CRAWL_CONNECTION_ERRORS.has(x[1]) ? 'js:crawl-connection' : `js:net-${slug(x[1].slice(4))}`;
  },
  (m) => {
    const x = /Minified React error #(\d+)/.exec(m);
    return x ? `js:react-${x[1]}` : null;
  },
  (m) =>
    /Content Security Policy/.test(m) ? (/report-only/i.test(m) ? 'js:csp-report-only' : 'js:csp') : null,
  (m) => (/Failed to fetch|NetworkError when attempting to fetch/.test(m) ? 'js:fetch-failed' : null),
  (m) => {
    const x = FAILED_TO_EXECUTE.exec(m);
    return x ? `js:dom-${slug(x[1], 24)}` : null;
  },
  // Not anchored: the same error arrives as "fbq is not defined" from the page's
  // error event and "Uncaught ReferenceError: fbq is not defined" from the
  // console, and both are one fault.
  (m) => {
    const x = NOT_DEFINED.exec(m);
    return x ? `js:undef-${slug(x[1], 32)}` : null;
  },
  (m) => {
    const x = /Cannot read propert(?:y|ies) of (?:undefined|null)(?: \(reading '([^']+)'\))?/.exec(m);
    return x ? `js:null-read${x[1] ? '-' + slug(x[1], 24) : ''}` : null;
  },
];

export function jsIdOf(issue) {
  const message = jsMessageOf(issue);
  for (const cls of CLASSES) {
    const id = cls(message);
    if (id) return id;
  }
  return `js:other-${hash8(message)}`;
}

// Known globals, so the row can say which product is broken rather than which
// identifier. What a client recognises is "the Facebook pixel", not "fbq".
const KNOWN_GLOBALS = {
  fbq: 'the Meta (Facebook) Pixel',
  gtag: 'Google Analytics (gtag.js)',
  ga: 'Google Analytics',
  datalayer: 'Google Tag Manager',
  jquery: 'jQuery',
  $: 'jQuery',
  hj: 'Hotjar',
  clarity: 'Microsoft Clarity',
  _learnq: 'Klaviyo',
};

// React's hydration errors: the HTML the server sent is not what React rendered.
const HYDRATION = new Set(['418', '423', '425']);

const trim = (s, n = 90) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);

function httpEntry(code) {
  const n = Number(code);
  const what =
    n === 404
      ? 'a file that does not exist (HTTP 404)'
      : n >= 500
        ? `a resource the server fails to produce (HTTP ${n})`
        : `a resource the server refuses (HTTP ${n})`;
  return {
    name: `A resource fails with HTTP ${n}`,
    severity: n >= 500 ? 'critical' : 'warning',
    category: 'Network requests',
    unit: 'errors',
    one: `1 page requests ${what}`,
    many: `{n} requests fail with HTTP ${n}, across {pages}`,
    same: `{pages} request ${what}`,
    why:
      n === 404
        ? 'The page asks for a script, stylesheet, image or data URL that is not there. The browser logs it as an error, and whatever depended on it — a widget, a font, a tracking call — is missing.'
        : `The page asks the server for a script, image or data call and gets HTTP ${n} back. The browser logs it as an error, and whatever depended on that response is missing or broken.`,
    impact: 'Part of the page may not work',
    fix: `The console message does not say which address failed. Open a page from the list with DevTools' Network tab filtered to status ${n} to find the request, then fix its address or parameters, or remove it.`,
  };
}

function reactEntry(n) {
  const hydration = HYDRATION.has(n);
  return {
    name: hydration ? `React hydration mismatch (#${n})` : `React error #${n}`,
    severity: 'warning',
    category: 'Framework',
    unit: 'errors',
    one: hydration
      ? `1 page has server and browser HTML that disagree (React #${n})`
      : `1 page throws React error #${n}`,
    many: hydration
      ? `{n} hydration mismatches (React #${n}), across {pages}`
      : `{n} React #${n} errors, across {pages}`,
    same: hydration
      ? `{pages} have server and browser HTML that disagree (React #${n})`
      : `{pages} throw React error #${n}`,
    why: hydration
      ? 'The HTML the server sent does not match what React rendered in the browser. React throws the server version away and re-renders, so the page flickers, loads slower, and anything that relied on the first render can misbehave. Usually a date, a random value, a browser-only check or invalid nesting.'
      : "A production build of React threw this error. The message is shortened in production; React's page for the number has the full text and the usual causes.",
    impact: hydration ? 'Page re-renders on load' : 'Part of the page may not render',
    fix: hydration
      ? "Find what differs between the server and the browser: values from Date, Math.random or window read during render, or markup the browser corrects (a <div> inside a <p>). React's page for this error lists the common causes."
      : "Open React's page for the error number for the full message and fixes, then reproduce it in a development build, which names the component.",
    fixUrl: `https://react.dev/errors/${n}`,
  };
}

function undefEntry(id, message) {
  const found = NOT_DEFINED.exec(message);
  const symbol = found ? found[1] : id.replace(/^js:undef-/, '');
  const product = KNOWN_GLOBALS[symbol.toLowerCase()];
  return {
    name: `${symbol} is not defined`,
    severity: 'warning',
    category: 'Scripts',
    unit: 'errors',
    one: `1 page calls ${symbol}, which is not defined`,
    many: `{n} "${symbol} is not defined" errors, across {pages}`,
    same: `{pages} call ${symbol}, which is not defined`,
    why: product
      ? `${symbol} belongs to ${product}. The page calls it before the script that defines it has loaded, or after that script was removed or blocked — so whatever it was meant to do (usually a tracking event) silently does not happen on these pages.`
      : `A script on the page calls ${symbol}, which does not exist when it runs — usually a third-party script that failed to load, loads later than the code that uses it, or was removed while calls to it remain.`,
    impact: product ? 'Tracking or feature silently broken' : 'Feature silently broken',
    fix: product
      ? `Check that ${product} is still installed and loads before the code that calls ${symbol} (in the theme, Google Tag Manager or a plugin). If it was removed on purpose, remove the calls too, or guard them: if (window.${symbol}) { … }.`
      : `Load the script that defines ${symbol} before the code that calls it, or guard the call: if (window.${symbol}) { … }.`,
  };
}

const ENTRIES = {
  'js:crawl-connection': {
    name: 'Resources not reached during this crawl',
    severity: 'notice',
    category: 'This crawl',
    unit: 'errors',
    one: "1 page could not fetch a resource — the crawler's connection dropped",
    many: "{n} resources could not be fetched — the crawler's connection dropped, across {pages}",
    same: "{pages} could not fetch a resource — the crawler's connection dropped",
    why: "The browser inside the crawler lost its connection while these pages were loading — the computer went to sleep, lost Wi-Fi, or DNS failed. The site was never asked for these files, so nothing here says the site is broken.",
    impact: 'Nothing to fix on the site',
    fix: 'Run the crawl again on a stable connection, with the machine kept awake.',
  },
  'js:fetch-failed': {
    name: 'A fetch() call fails',
    severity: 'warning',
    category: 'Network requests',
    unit: 'errors',
    one: '1 page makes a request that gets no response',
    many: '{n} requests get no response ("Failed to fetch"), across {pages}',
    same: '{pages} make a request that gets no response ("Failed to fetch")',
    why: "A script on the page called fetch() and got nothing back at all: the address was unreachable, the request was blocked (CORS, a Content Security Policy, an ad-blocker), or the connection dropped. The text before \"Failed to fetch\" usually names the feature — \"Fetch cart count failed\", for example.",
    impact: 'A feature does not load its data',
    fix: "Open a page from the list with DevTools' Network tab open and find the request marked failed or (blocked). Fix its address or the server's CORS headers. If the crawl's connection was also dropping, re-run before treating these as real.",
  },
  'js:csp': {
    name: 'Blocked by the Content Security Policy',
    severity: 'warning',
    category: 'Security policy',
    unit: 'errors',
    one: '1 page loads something its own security policy blocks',
    many: '{n} Content Security Policy violations, across {pages}',
    same: '{pages} load something their own security policy blocks',
    why: "The site's Content Security Policy forbids something the page tries to do — load a script, a font or a frame from a domain it does not list — and the browser blocked it. Whatever that was, it does not work.",
    impact: 'Something on the page is blocked',
    fix: 'Read the domain in the message and either add it to the policy (if it is meant to load) or remove whatever requests it (if it is not).',
  },
  'js:csp-report-only': {
    name: 'Would break under the Content Security Policy',
    severity: 'notice',
    category: 'Security policy',
    unit: 'errors',
    one: '1 page does something its report-only security policy would block',
    many: '{n} report-only Content Security Policy violations, across {pages}',
    same: '{pages} do something their report-only security policy would block',
    why: 'The policy is in report-only mode, so nothing was actually blocked — the browser only logged what would break if the policy were enforced. Worth resolving before switching it on.',
    impact: 'None yet — would break if enforced',
    fix: 'Add the domain in the message to the policy, or stop loading it, before moving the policy from report-only to enforced.',
  },
};

function domEntry(id, message) {
  const found = FAILED_TO_EXECUTE.exec(message);
  const method = found ? found[1] : id.replace(/^js:dom-/, '');
  const on = found ? found[2] : 'Node';
  return {
    name: `${method} fails on ${on}`,
    severity: 'warning',
    category: 'Scripts',
    unit: 'errors',
    one: `1 page has a script whose ${method}() call is refused`,
    many: `{n} refused ${method}() calls, across {pages}`,
    same: `{pages} have a script whose ${method}() call is refused`,
    why: `A script tried to change the page with ${on}.${method}() and the browser refused, because the page was not in the state the script assumed. Common when two scripts — a framework and a third-party widget, or a hydration mismatch — both rearrange the same part of the page.`,
    impact: 'Part of the page may not render',
    fix: 'Reproduce on one of the pages with DevTools open: the stack trace names the script. Look for code, often third-party, that moves or removes elements the framework still expects to find.',
  };
}

function nullReadEntry(id, message) {
  const found = /Cannot read propert(?:y|ies) of (undefined|null)(?: \(reading '([^']+)'\))?/.exec(message);
  const prop = found && found[2] ? found[2] : null;
  const said = prop ? `"${prop}" of a value that is not there` : 'a property of a value that is not there';
  return {
    name: prop ? `Reads "${prop}" of undefined` : 'Reads a property of undefined',
    severity: 'warning',
    category: 'Scripts',
    unit: 'errors',
    one: `1 page has a script that reads ${said}`,
    many: `{n} reads of ${said}, across {pages}`,
    same: `{pages} have a script that reads ${said}`,
    why: 'A script expected an element or piece of data that is missing on these pages, and stops at that line. Whatever it was setting up — often a slider, menu or tracking snippet written for one template — does not run.',
    impact: 'Feature silently broken',
    fix: 'Open a page from the list with DevTools open: the stack trace names the script and line. Guard the read (optional chaining, value?.' + (prop || 'x') + ') or only run the script on pages that have what it needs.',
  };
}

function netEntry(id) {
  const code = 'ERR_' + id.replace(/^js:net-/, '').toUpperCase().replace(/-/g, '_');
  return {
    name: `A resource fails with ${code}`,
    severity: 'warning',
    category: 'Network requests',
    unit: 'errors',
    one: `1 page requests a resource that fails with ${code}`,
    many: `{n} requests fail with ${code}, across {pages}`,
    same: `{pages} request a resource that fails with ${code}`,
    why: `The browser could not fetch a file the page asked for and reported ${code} — a connection-level failure rather than an answer from the server.`,
    impact: 'Part of the page may not work',
    fix: "Open a page from the list with DevTools' Network tab open to find the failing request, then fix its address, certificate or server.",
  };
}

// A message none of the classes recognise: its own row, named after itself, with
// no advice rather than borrowed advice.
function otherEntry(message) {
  const name = trim(message || 'Unrecognised JavaScript error');
  return {
    name,
    severity: 'warning',
    category: 'Other',
    unit: 'errors',
    one: `1 page throws: ${name}`,
    many: `{n} errors across {pages}: ${name}`,
    same: `{pages} throw: ${name}`,
    why: '',
    impact: '',
    fix: '',
    unclassified: true,
  };
}

export function jsRuleFor(id, sample) {
  if (ENTRIES[id]) return ENTRIES[id];
  const message = sample ? jsMessageOf(sample) : '';
  let x;
  if ((x = /^js:http-(\d{3})$/.exec(id))) return httpEntry(x[1]);
  if ((x = /^js:react-(\d+)$/.exec(id))) return reactEntry(x[1]);
  if (id.startsWith('js:undef-')) return undefEntry(id, message);
  if (id.startsWith('js:dom-')) return domEntry(id, message);
  if (id.startsWith('js:null-read')) return nullReadEntry(id, message);
  if (id.startsWith('js:net-')) return netEntry(id);
  return otherEntry(message);
}

export const JS_CATALOGUE = {
  idOf: jsIdOf,
  ruleFor: jsRuleFor,
  categories: ['Scripts', 'Network requests', 'Framework', 'Security policy', 'This crawl', 'Other'],
};
