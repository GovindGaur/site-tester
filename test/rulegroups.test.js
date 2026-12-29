// The grouped Failed pages, JS errors and Accessibility tabs.
//
// Each is the site audit's table fed from a catalogue in lib/rulegroups/, and
// each catalogue answers one question — which check does this finding belong
// to? — out of data that was never written with the question in mind: a failed
// page's kind is only in its detail, a JS error's in free text, an axe rule in
// the middle of a key whose other segments may contain pipes.
//
// The tests that matter most are the conservation ones. A grouping that loses a
// finding is worse than no grouping, because the table then claims to be the
// whole list while it is not — and nobody counts 602 rows to check.
import test from 'node:test';
import assert from 'node:assert/strict';

import { atomicIssues, keyTail } from '../lib/issues.js';
import { groupSeoIssues, SEO_CATALOGUE, SEVERITIES } from '../lib/seorules.js';
import { LOAD_CATALOGUE, cleanLoadDetail, loadIdOf, loadRuleFor } from '../lib/rulegroups/load.js';
import { JS_CATALOGUE, jsIdOf, jsRuleFor } from '../lib/rulegroups/js.js';
import { A11Y_CATALOGUE, a11yRuleFor, axeRuleOf } from '../lib/rulegroups/a11y.js';

// A navigation error exactly as Playwright stores it: one line of error, then a
// call log painted with terminal colour codes.
const NAV_ERROR = (code, url) =>
  `page.goto: net::${code} at ${url}\nCall log:\n\u001b[2m  - navigating to "${url}", waiting until "domcontentloaded"\u001b[22m\n`;

const load = (url, detail) => ({ key: `load|${url}`, type: 'Page failed to load', url, detail });

// The fourteen distinct messages from a real 602-error crawl, with the check
// each belongs to. Lifted from the database rather than written, so they carry
// the stableMessage() masking (<hash>, <pos>) real keys do.
const REAL_JS = [
  ['Failed to load resource: the server responded with a status of 400 ()', 'js:http-400'],
  ['Minified React error #418; visit https://react.dev/errors/418?args[]=HTML&args[]= for the full message or use the non-minified dev environment for full errors and additional helpful warnings.', 'js:react-418'],
  ['fbq is not defined', 'js:undef-fbq'],
  ["Framing 'https://www.google.com/' violates the following report-only Content Security Policy directive: \"frame-ancestors 'self'\". The violation has been logged, but no further action has been taken.", 'js:csp-report-only'],
  ['Failed to load resource: the server responded with a status of 400 (Bad Request)', 'js:http-400'],
  ['Failed to load resource: the server responded with a status of 404 ()', 'js:http-404'],
  ['TypeError: Failed to fetch at https://cdn.jsdelivr.net/npm/@google/model-viewer@4.3.1/dist/model-viewer.min.js:<pos>', 'js:fetch-failed'],
  ['Failed to load resource: net::ERR_NETWORK_IO_SUSPENDED', 'js:crawl-connection'],
  ['Fetch cart count failed TypeError: Failed to fetch', 'js:fetch-failed'],
  ['prestaContextClient fetch failed: TypeError: Failed to fetch at https://timeless.simuldigital.agency/_next/static/chunks/2896-<hash>.js:<pos> at i (https://timeless.simuldigital.agency/_next/static/ch', 'js:fetch-failed'],
  ['Fetch cart count failed TypeError: Failed to fetch at p (https://timeless.simuldigital.agency/_next/static/chunks/app/layout-<hash>.js:<pos>) at m (https://timeless.simuldigital.agency/_next/static/ch', 'js:fetch-failed'],
  ['Fetch partial data failed: TypeError: Failed to fetch at HTMLDocument.<anonymous> (https://timeless.simuldigital.agency/themes/classicchild/assets/cache/bottom-<hash>.js:<pos>)', 'js:fetch-failed'],
  ["Failed to execute 'insertBefore' on 'Node': The node before which the new node is to be inserted is not a child of this node.", 'js:dom-insertbefore'],
  ['Failed to load saved swatches TypeError: Failed to fetch at https://timeless.simuldigital.agency/_next/static/chunks/app/%5B...categoryPath%5D/page-<hash>.js:<pos> at https://timeless.simuldigital.age', 'js:fetch-failed'],
];

const js = (url, message) => ({ key: `js|${url}|${message}`, type: 'JavaScript error', url, detail: message });

/* ---------------- keyTail ---------------- */

test('keyTail reads past a page URL that contains a pipe', () => {
  // Counting segments from the start would take "b?x=1" for the rule.
  const [issue] = atomicIssues({
    pages: [{ url: 'https://x.test/a|b?x=1', ok: true, jsErrors: ['fbq is not defined'], brokenImages: [] }],
  });
  assert.equal(keyTail(issue), 'fbq is not defined');
});

test('keyTail keeps a CSS target that contains a pipe whole', () => {
  // `[lang|="en"]` is a legal selector. Counting from the end would take its
  // tail for the target and the rule id with it.
  const [issue] = atomicIssues({
    pages: [
      {
        url: 'https://x.test/p|q',
        ok: true,
        brokenImages: [],
        jsErrors: [],
        a11y: [{ id: 'link-name', impact: 'serious', help: 'Links must have discernible text', target: '[lang|="en"] > a' }],
      },
    ],
  });
  assert.equal(keyTail(issue), 'link-name|[lang|="en"] > a');
  assert.equal(axeRuleOf(issue), 'link-name');
});

test('keyTail answers null for a key it cannot place, rather than guessing', () => {
  assert.equal(keyTail({ key: 'js|https://elsewhere.test/|x', url: 'https://x.test/' }), null);
  assert.equal(keyTail({ key: 'nopipes', url: '' }), null);
});

/* ---------------- Failed pages ---------------- */

test('a 404 and a dropped connection are never the same check', () => {
  // The whole reason this tab is grouped: the first is the site's to fix, the
  // second is the crawler going to sleep.
  assert.equal(loadIdOf(load('https://x.test/a', 'HTTP status 404')), 'load:http-404');
  for (const code of ['ERR_NETWORK_IO_SUSPENDED', 'ERR_INTERNET_DISCONNECTED', 'ERR_NAME_NOT_RESOLVED']) {
    assert.equal(loadIdOf(load('https://x.test/b', NAV_ERROR(code, 'https://x.test/b'))), 'load:crawl-connection', code);
  }
  assert.equal(loadRuleFor('load:http-404').severity, 'critical');
  assert.equal(loadRuleFor('load:crawl-connection').severity, 'notice');
  assert.match(loadRuleFor('load:crawl-connection').impact, /nothing to fix/i);
});

test('a connection error the server caused is not mistaken for the crawler', () => {
  // ERR_CONNECTION_REFUSED is the server turning the crawler away — a real fault.
  const id = loadIdOf(load('https://x.test/c', NAV_ERROR('ERR_CONNECTION_REFUSED', 'https://x.test/c')));
  assert.equal(id, 'load:net-connection-refused');
  assert.equal(loadRuleFor(id).severity, 'critical');
});

test('each HTTP status is its own check, graded by what it means', () => {
  // Source-derived cases (no 5xx or timeout exists in the stored data yet), so
  // these pin the shapes of lib/issues.js and Playwright's timeout message.
  assert.equal(loadIdOf(load('u', 'HTTP status 503')), 'load:http-503');
  assert.equal(loadRuleFor('load:http-503').severity, 'critical');
  assert.equal(loadRuleFor('load:http-410').severity, 'warning');
  assert.equal(loadRuleFor('load:http-429').category, 'This crawl');
  assert.equal(loadIdOf(load('u', 'page.goto: Timeout 35000ms exceeded.\nCall log:\n')), 'load:timeout');
});

test('a failed page nothing recognises still gets a row, with no invented advice', () => {
  for (const detail of ['HTTP status ?', 'something odd', '']) {
    assert.equal(loadIdOf(load('u', detail)), 'load:unknown', JSON.stringify(detail));
  }
  const rule = loadRuleFor('load:unknown');
  assert.equal(rule.impact, '');
  assert.equal(rule.fix, '');
});

test('a navigation error reads as its one error line, without the call log', () => {
  const clean = cleanLoadDetail(NAV_ERROR('ERR_NETWORK_IO_SUSPENDED', 'https://x.test/p'));
  assert.equal(clean, 'page.goto: net::ERR_NETWORK_IO_SUSPENDED at https://x.test/p');
  assert.ok(!/\u001b/.test(clean), 'no terminal colour codes');
  assert.equal(cleanLoadDetail('HTTP status 404'), 'HTTP status 404');
});

/* ---------------- JS errors ---------------- */

test('every real message from a 602-error crawl lands in the check it belongs to', () => {
  for (const [message, want] of REAL_JS) {
    assert.equal(jsIdOf(js('https://x.test/p', message)), want, message.slice(0, 60));
  }
  // Fourteen messages, eight checks — and nothing left for the catch-all.
  assert.equal(new Set(REAL_JS.map(([, id]) => id)).size, 8);
});

test('the same fault reported two ways is one check', () => {
  // The page's error event and the console say it differently.
  assert.equal(jsIdOf(js('u', 'fbq is not defined')), 'js:undef-fbq');
  assert.equal(jsIdOf(js('u', 'Uncaught ReferenceError: fbq is not defined')), 'js:undef-fbq');
});

test('an unrecognised message gets a row of its own, named after itself', () => {
  const a = js('https://x.test/a', 'Something entirely new happened in widget.js');
  const id = jsIdOf(a);
  assert.match(id, /^js:other-[0-9a-f]{8}$/);
  assert.equal(jsIdOf(js('https://x.test/b', 'Something entirely new happened in widget.js')), id, 'same message, same check');
  assert.notEqual(jsIdOf(js('u', 'A different new thing')), id);
  const rule = jsRuleFor(id, a);
  assert.match(rule.name, /Something entirely new/);
  // "Not known" rather than borrowed advice.
  assert.equal(rule.why, '');
  assert.equal(rule.impact, '');
  assert.equal(rule.fix, '');
});

test('a React error links to React’s own page for its number', () => {
  assert.equal(jsRuleFor('js:react-418').fixUrl, 'https://react.dev/errors/418');
  assert.match(jsRuleFor('js:react-418').name, /hydration/i);
});

test('the Facebook pixel is named for what it is, not for its identifier', () => {
  const rule = jsRuleFor('js:undef-fbq', js('u', 'fbq is not defined'));
  assert.match(rule.why, /Meta \(Facebook\) Pixel/);
});

test('a JS check id is safe as a URL segment, a database key and a filename', () => {
  // A check id is the ClickUp route's path segment and half of a primary key. A
  // raw 200-character message is none of those things.
  const messages = [
    ...REAL_JS.map(([m]) => m),
    "Cannot read properties of undefined (reading 'a/b?c#d%e')",
    'x/y?z is not defined',
    'totally unknown / with ? odd # chars %',
  ];
  for (const m of messages) {
    const id = jsIdOf(js('u', m));
    assert.match(id, /^[a-z0-9][a-z0-9:_.-]{0,47}$/, `${id} (from ${m.slice(0, 40)})`);
  }
});

/* ---------------- Accessibility ---------------- */

const a11yIssue = (url, rule, target, impact = 'serious', help = 'Links must have discernible text') => ({
  key: `a11y|${url}|${rule}|${target}`,
  type: 'Accessibility',
  url,
  detail: `[${impact}] ${help} — ${target}`,
});

test('accessibility groups by axe rule, not by element', () => {
  const current = [
    a11yIssue('https://x.test/1', 'link-name', '#trustpilot-link'),
    a11yIssue('https://x.test/1', 'link-name', 'a[href=""]'),
    a11yIssue('https://x.test/2', 'link-name', '#trustpilot-link'),
    a11yIssue('https://x.test/2', 'color-contrast', '.nb-products', 'serious', 'Elements must meet minimum color contrast ratio thresholds'),
  ];
  const g = groupSeoIssues({ current, catalogue: A11Y_CATALOGUE });
  const link = g.rules.find((r) => r.id === 'a11y:link-name');
  assert.equal(link.count, 3);
  assert.equal(link.pageCount, 2);
  // Counted in elements, so the headline states both numbers.
  assert.equal(link.unit.many, 'failing elements');
  assert.match(link.headline, /^3 links .* across 2 pages$/);
  assert.equal(link.fixUrl, 'https://dequeuniversity.com/rules/axe/4.13/link-name');
});

test('axe impact decides severity, read from the stored detail', () => {
  assert.equal(a11yRuleFor('a11y:link-name', a11yIssue('u', 'link-name', 't', 'critical')).severity, 'critical');
  assert.equal(a11yRuleFor('a11y:link-name', a11yIssue('u', 'link-name', 't', 'serious')).severity, 'warning');
});

test('a rule axe does not know still renders from the stored detail', () => {
  // The payload and axe's rule list can both move on; the stored detail is
  // what was true for that run.
  const rule = a11yRuleFor('a11y:made-up-rule', a11yIssue('u', 'made-up-rule', 't', 'serious', 'A rule from a future axe'));
  assert.equal(rule.name, 'A rule from a future axe');
  assert.equal(rule.category, 'Accessibility');
  assert.ok(!('fixUrl' in rule));
});

/* ---------------- Shared: the engine and its contract ---------------- */

const CATALOGUES = [
  ['failed', LOAD_CATALOGUE, () => [
    load('https://x.test/1', 'HTTP status 404'),
    load('https://x.test/2', 'HTTP status 404'),
    load('https://x.test/3', NAV_ERROR('ERR_INTERNET_DISCONNECTED', 'https://x.test/3')),
    load('https://x.test/4', 'HTTP status 500'),
    load('https://x.test/5', 'nothing recognisable'),
  ]],
  ['js', JS_CATALOGUE, () => [
    ...REAL_JS.map(([m], i) => js(`https://x.test/${i % 5}`, m)),
    js('https://x.test/9', 'an error nobody has seen before'),
  ]],
  ['a11y', A11Y_CATALOGUE, () => [
    a11yIssue('https://x.test/1', 'link-name', '#a'),
    a11yIssue('https://x.test/1', 'image-alt', 'img', 'critical', 'Images must have alternative text'),
    a11yIssue('https://x.test/2', 'frame-title', 'iframe', 'serious', 'Frames must have an accessible name'),
  ]],
];

for (const [name, catalogue, fixture] of CATALOGUES) {
  test(`${name}: every finding is in exactly one group, and none is lost`, () => {
    const current = fixture();
    const g = groupSeoIssues({ current, catalogue });
    assert.equal(g.counts.issues, current.length);
    assert.equal(g.rules.reduce((n, r) => n + r.count, 0), current.length, 'group counts add up to the flat list');
    const keys = g.rules.flatMap((r) => r.pages.map((p) => p.key));
    assert.equal(new Set(keys).size, current.length, 'no finding in two groups');
    assert.deepEqual(new Set(keys), new Set(current.map((i) => i.key)), 'no finding missing from every group');
  });

  test(`${name}: every entry is inside the three severities and says its counts properly`, () => {
    // A severity outside SEVERITIES sorts to the top of every list while the
    // chips never show it — the count leaks into the JSON and out of the UI.
    const g = groupSeoIssues({ current: fixture(), catalogue });
    for (const r of g.rules) {
      assert.ok(SEVERITIES.includes(r.severity), `${r.id}: ${r.severity}`);
      assert.ok(r.headline && !/\{n\}|\{pages\}/.test(r.headline), `${r.id}: unfilled placeholder in "${r.headline}"`);
      assert.ok(r.category, `${r.id} has no category`);
      const rule = catalogue.ruleFor(r.id, r.pages[0]);
      assert.match(rule.many, /\{n\}|\{pages\}/, `${r.id}: many carries no count`);
      assert.ok(!/\{n\}/.test(rule.one), `${r.id}: one carries {n}`);
      if (rule.same) assert.ok(/\{pages\}/.test(rule.same) && !/\{n\}/.test(rule.same), `${r.id}: same`);
    }
  });

  test(`${name}: a previous version marks what is new and what was fixed`, () => {
    const current = fixture();
    const [first, ...rest] = current;
    // The previous version had everything but the first finding, plus one that is
    // gone now.
    const gone = { ...rest[0], key: rest[0].key + '-gone', url: 'https://x.test/gone' };
    const g = groupSeoIssues({ current, previous: [...rest, gone], catalogue });
    const newOnes = g.rules.flatMap((r) => r.pages).filter((p) => p.state === 'new');
    assert.deepEqual(newOnes.map((p) => p.key), [first.key]);
    assert.equal(g.counts.fixed, 1);
  });
}

test('the trend can tell failed-page kinds apart in past runs', () => {
  // A failed page's check is in its detail, so a history of bare keys would put
  // every past failure under one id and the trend would read flat for all of
  // them. db.issueHistory hands back rows for exactly this.
  const now = [load('https://x.test/1', 'HTTP status 404')];
  const history = [
    { version: '0.1', rows: [load('https://x.test/1', 'HTTP status 404'), load('https://x.test/2', 'HTTP status 404')] },
    { version: '0.2', rows: now },
  ];
  const g = groupSeoIssues({ current: now, history, catalogue: LOAD_CATALOGUE });
  assert.deepEqual(g.rules[0].trend.map((t) => t.count), [2, 1]);
});

test('the site audit is exactly what it was without a catalogue argument', () => {
  // SEO_CATALOGUE is the default, and passing it must change nothing — the
  // site audit's rows, order and counts are what clients already have.
  const current = [
    { key: 'seo|https://x.test/a|missing-title', url: 'https://x.test/a', type: 'SEO', detail: '' },
    { key: 'seo|https://x.test/b|missing-title', url: 'https://x.test/b', type: 'SEO', detail: '' },
    { key: 'img|https://x.test/a|https://x.test/x.png', url: 'https://x.test/a', type: 'Broken image', detail: '' },
  ];
  const history = [{ version: '0.1', keys: current.map((i) => i.key) }];
  assert.deepEqual(
    groupSeoIssues({ current, history }),
    groupSeoIssues({ current, history, catalogue: SEO_CATALOGUE })
  );
  assert.ok(!groupSeoIssues({ current }).rules.some((r) => 'fixUrl' in r), 'SEO rows carry no fixUrl');
});
