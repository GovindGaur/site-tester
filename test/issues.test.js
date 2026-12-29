// Version numbering and the run-to-run issue diff. These are the functions that
// decide whether the dashboard says "fixed", "new" or "still open", so a
// regression here quietly rewrites a site's history.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  atomicIssues,
  diffIssues,
  issueCategory,
  isEmptySrcKey,
  isRetiredMobileKey,
  nextVersion,
  FIRST_VERSION,
} from '../lib/issues.js';
import { SLOW_PAGE_MS } from '../lib/thresholds.js';

test('nextVersion counts in tenths', () => {
  assert.equal(FIRST_VERSION, '0.1');
  assert.equal(nextVersion('0.1', 'patch'), '0.2');
  assert.equal(nextVersion('1.2', 'major'), '2.0');
  assert.equal(nextVersion('1.2'), '1.3', 'defaults to patch');
  assert.equal(nextVersion('1.2', 'minor'), '1.3', 'minor is a synonym for patch');
});

test('nextVersion rolls over at .9 rather than producing .10', () => {
  assert.equal(nextVersion('0.9'), '1.0');
  assert.equal(nextVersion('1.9'), '2.0');
  assert.equal(nextVersion('9.9'), '10.0');
});

// A database that has not been through the renumbering migration still holds
// three-part versions; those runs must keep moving forward from where they are.
test('nextVersion reads a legacy three-part version', () => {
  assert.equal(nextVersion('1.0.11'), '1.1');
  assert.equal(nextVersion('1.9.4'), '2.0');
  assert.equal(nextVersion('1.2.3', 'major'), '2.0');
});

test('nextVersion falls back to the first version for unusable input', () => {
  for (const bad of [null, undefined, '', 'v1', 'abc', '1.0.0-beta']) {
    assert.equal(nextVersion(bad), FIRST_VERSION);
  }
});

test('atomicIssues gives each broken image its own issue', () => {
  const issues = atomicIssues({
    pages: [{ url: 'https://x.test/p', ok: true, status: 200, brokenImages: ['https://x.test/a.png', 'https://x.test/b.png'] }],
  });
  assert.equal(issues.length, 2);
  assert.equal(new Set(issues.map((i) => i.key)).size, 2, 'keys must be distinct');
});

/* `<img src="">` is not a broken image.
 *
 * Off a real site: seven "broken images", six of them an empty placeholder tag
 * in a swatch popup. A browser resolves an empty src against the document, so
 * the crawl records the *page's own URL* as the image address and the row reads
 * "Broken image — <this very page>". Seven pages were checked against that and
 * nothing was missing from any of them, while the one image that genuinely 400s
 * sat in the middle of them, indistinguishable. */

test('an image whose src resolves to the page itself is not reported', () => {
  const page = 'https://x.test/p';
  const issues = atomicIssues({
    pages: [
      {
        url: page,
        ok: true,
        status: 200,
        // What the crawl records for <img src=""> beside a genuinely dead file.
        brokenImages: [page, 'https://x.test/gone.png'],
      },
    ],
  });

  assert.deepEqual(
    issues.filter((i) => i.type === 'Broken image').map((i) => i.detail),
    ['https://x.test/gone.png'],
    'only the image that will not load is an issue'
  );
});

test('the empty-src test reads the key as halves, so a URL may contain a pipe', () => {
  const page = 'https://x.test/p?f=a|b';
  assert.equal(isEmptySrcKey(`img|${page}|${page}`), true);
  assert.equal(isEmptySrcKey(`img|${page}|https://x.test/real.png`), false);
  // An exact match only. A file living under the page's own path is an ordinary
  // image, and hiding it would lose something a visitor can see.
  assert.equal(isEmptySrcKey('img|https://x.test/p|https://x.test/p/hero.jpg'), false);
  for (const other of ['seo|https://x.test/p|missing-h1', 'ext|https://o.test/x', '', null]) {
    assert.equal(isEmptySrcKey(other), false);
  }
});

test('atomicIssues ignores cache-busting params so an asset matches itself across runs', () => {
  const key = (v) =>
    atomicIssues({ pages: [{ url: 'https://x.test/p', ok: true, brokenImages: [`https://x.test/a.png?v=${v}`] }] })[0].key;
  assert.equal(key('1'), key('2'));
});

test('atomicIssues normalises volatile detail out of JS error keys', () => {
  const key = (msg) => atomicIssues({ pages: [{ url: 'https://x.test/p', ok: true, jsErrors: [msg] }] })[0].key;
  assert.equal(
    key('TypeError at bundle.a1b2c3d4e5.js:120:9'),
    key('TypeError at bundle.99887766ff.js:433:2'),
    'bundle hash and line:col must not affect identity'
  );
});

// Written against SLOW_PAGE_MS rather than the number it currently holds: both
// of these were `3001` and `3000` spelled out, and both broke the day the
// threshold moved — which is the same drift the constant exists to stop, only
// in the tests instead of the code. See test/slow-page-threshold.test.js for
// what the threshold itself is asserted to be.
test('atomicIssues keys a slow page on the page alone, not the millisecond count', () => {
  const key = (ms) => atomicIssues({ pages: [{ url: 'https://x.test/p', ok: true, loadMs: ms }] })[0].key;
  assert.equal(key(SLOW_PAGE_MS + 1), key(SLOW_PAGE_MS * 3));
});

test('atomicIssues does not flag a page just under the slow threshold', () => {
  assert.equal(atomicIssues({ pages: [{ url: 'https://x.test/p', ok: true, loadMs: SLOW_PAGE_MS }] }).length, 0);
  assert.equal(atomicIssues({ pages: [{ url: 'https://x.test/p', ok: true, loadMs: SLOW_PAGE_MS + 1 }] }).length, 1);
});

// Not a live setting any more — Broken links only was removed from the site
// modes (see test/site-modes.test.js). This guards the runs recorded while it
// was one: their stored results still say `mode: 'links'`, and atomicIssues is
// what rebuilds their issue list when the backoffice reads them back. Change
// what this returns and those old runs re-diff, reporting a page's accessibility
// and image findings as newly appeared. So it stays.
test('links mode reports only link problems', () => {
  const results = {
    mode: 'links',
    pages: [
      { url: 'https://x.test/a', ok: false, status: 404 },
      { url: 'https://x.test/b', ok: true, loadMs: 9000, brokenImages: ['https://x.test/i.png'], jsErrors: ['boom'] },
    ],
    externalLinks: [{ url: 'https://out.test/', ok: false, status: 500 }],
  };
  const types = atomicIssues(results).map((i) => i.type);
  assert.deepEqual(types.sort(), ['Broken external link', 'Page failed to load']);
});

test('diffIssues separates added, fixed and ongoing', () => {
  const prev = [{ key: 'a' }, { key: 'b' }];
  const curr = [{ key: 'b' }, { key: 'c' }];
  const d = diffIssues(prev, curr);
  assert.deepEqual(d.added.map((i) => i.key), ['c']);
  assert.deepEqual(d.fixed.map((i) => i.key), ['a']);
  assert.deepEqual(d.ongoing.map((i) => i.key), ['b']);
});

test('diffIssues copes with a missing previous run', () => {
  const d = diffIssues(null, [{ key: 'a' }]);
  assert.deepEqual(d.added.map((i) => i.key), ['a']);
  assert.deepEqual(d.fixed, []);
  assert.deepEqual(d.ongoing, []);
});

/* ---------------- The diff only judges what both runs looked at ----------------
 *
 * The whole reason a mode may run less than everything. Without these, moving a
 * site to SEO Testing reports its accessibility backlog as repaired and moving
 * it back reports the lot as newly broken — numbers that reach a client.
 */

const ALL_ON = { crawl: true, func: true, external: true, a11y: true, seo: true, ssl: true, mobile: true };

test('a category this run did not check is not reported fixed', () => {
  const prev = [{ key: 'a11y|https://x.test/|color-contrast|h1' }, { key: 'load|https://x.test/dead' }];
  // This run skipped accessibility and found the dead page repaired.
  const d = diffIssues(prev, [], { prevChecks: ALL_ON, currChecks: { ...ALL_ON, a11y: false } });
  assert.deepEqual(d.fixed.map((i) => i.key), ['load|https://x.test/dead'], 'only the checked one');
  assert.deepEqual(d.ongoing.map((i) => i.key), ['a11y|https://x.test/|color-contrast|h1']);
  assert.deepEqual(d.added, []);
});

test('a category the previous run did not check is not reported new', () => {
  const curr = [{ key: 'seo|https://x.test/|meta-description' }, { key: 'img|https://x.test/|a.png' }];
  // Last time SEO was switched off, so its findings are newly *seen*, not newly made.
  const d = diffIssues([], curr, { prevChecks: { ...ALL_ON, seo: false }, currChecks: ALL_ON });
  assert.deepEqual(d.added.map((i) => i.key), ['img|https://x.test/|a.png']);
  assert.deepEqual(d.ongoing.map((i) => i.key), ['seo|https://x.test/|meta-description']);
  assert.deepEqual(d.fixed, []);
});

test('switching a site between modes claims nothing either way', () => {
  // The exact move that deleted "Broken links only": a full audit, then a run
  // that only looked at SEO, then back again.
  const full = [
    { key: 'a11y|https://x.test/|contrast|h1' },
    { key: 'func|Cart page reachable' },
    { key: 'seo|https://x.test/|meta-description' },
  ];
  const seoOnly = { crawl: true, func: false, external: true, a11y: false, seo: true, ssl: false, mobile: false };
  const seoRun = [{ key: 'seo|https://x.test/|meta-description' }];

  const into = diffIssues(full, seoRun, { prevChecks: ALL_ON, currChecks: seoOnly });
  assert.deepEqual(into.fixed, [], 'nothing was repaired by narrowing the mode');
  assert.equal(into.ongoing.length, 3);

  const back = diffIssues(seoRun, full, { prevChecks: seoOnly, currChecks: ALL_ON });
  assert.deepEqual(back.added, [], 'nothing broke by widening it again');
  assert.deepEqual(back.fixed, []);
});

test('diffIssues without check context behaves exactly as it always did', () => {
  // The compatibility guard. Callers with no run to ask keep the plain key
  // comparison, and so does every stored run from before runs recorded one.
  const prev = [{ key: 'a11y|x' }, { key: 'seo|y' }];
  const curr = [{ key: 'seo|y' }, { key: 'img|z' }];

  for (const opts of [undefined, {}, { prevChecks: null, currChecks: null }]) {
    const d = diffIssues(prev, curr, opts);
    assert.deepEqual(d.added.map((i) => i.key), ['img|z']);
    assert.deepEqual(d.fixed.map((i) => i.key), ['a11y|x']);
    assert.deepEqual(d.ongoing.map((i) => i.key), ['seo|y']);
  }
});

test('an unrecorded category on either side is read as checked', () => {
  // A run from before checks_done existed ran all five, so assuming otherwise
  // would stop reporting real fixes rather than start reporting false ones.
  const d = diffIssues([{ key: 'a11y|x' }], [], { prevChecks: null, currChecks: ALL_ON });
  assert.deepEqual(d.fixed.map((i) => i.key), ['a11y|x']);

  // An unknown key prefix is treated the same way, for the same reason.
  const e = diffIssues([{ key: 'whatsthis|x' }], [], { prevChecks: ALL_ON, currChecks: { ...ALL_ON, a11y: false } });
  assert.deepEqual(e.fixed.map((i) => i.key), ['whatsthis|x']);
});

/* ---------------- Internal links without a crawl ----------------
 *
 * A crawling run learns an internal link's status by fetching its target. A
 * one-page run cannot, so lib/tester.js HTTP-checks them instead and records
 * `internalLinks`; atomicIssues folds those into the same status map. The
 * finding must read identically whichever way the status was learned.
 */

test('a one-page run reports a broken internal link from the HTTP check', () => {
  const results = {
    checks: { crawl: true, func: false, external: true, a11y: false, seo: true, ssl: true, mobile: false },
    pages: [
      { url: 'https://x.test/', ok: true, status: 200, internalLinks: ['https://x.test/dead'] },
    ],
    // Nothing crawled the target; this is what the link check found.
    internalLinks: [{ url: 'https://x.test/dead', status: 404, ok: false }],
  };
  const found = atomicIssues(results).find((i) => i.key.endsWith('broken-internal-link'));
  assert.ok(found, 'the finding is raised');
  assert.equal(found.type, 'SEO', 'same type a crawled run produces');
  assert.equal(found.url, 'https://x.test/', 'keyed on the page holding the link');
});

test('a link the check found healthy is not reported', () => {
  const results = {
    checks: { crawl: true, func: false, external: true, a11y: false, seo: true, ssl: true, mobile: false },
    pages: [{ url: 'https://x.test/', ok: true, status: 200, internalLinks: ['https://x.test/fine'] }],
    internalLinks: [{ url: 'https://x.test/fine', status: 200, ok: true }],
  };
  assert.ok(!atomicIssues(results).some((i) => i.key.endsWith('broken-internal-link')));
});

test('a crawled status wins over a link-checked one for the same URL', () => {
  // The crawl loaded the page and measured it; the link check only asked after
  // it. They should never disagree, but if they do the measurement is the truth.
  const results = {
    checks: { crawl: true, func: true, external: true, a11y: false, seo: true, ssl: true, mobile: false },
    pages: [
      { url: 'https://x.test/', ok: true, status: 200, internalLinks: ['https://x.test/b'] },
      { url: 'https://x.test/b', ok: true, status: 200, internalLinks: [] },
    ],
    internalLinks: [{ url: 'https://x.test/b', status: 500, ok: false }],
  };
  assert.ok(!atomicIssues(results).some((i) => i.key.endsWith('broken-internal-link')));
});

/* ---------------- Design Match reports only its comparison ----------------
 *
 * The mode compares a page against its Figma design. It was never asked about
 * the page's search findings, links, images, scripts or timings, and four of
 * those answered to no switch at all until `pageAudit` existed.
 */

const DESIGN_MATCH = { crawl: true, pageAudit: false, func: false, external: false, a11y: false, seo: false, ssl: false, mobile: false };
const FULL_AUDIT = { crawl: true, pageAudit: true, func: true, external: true, a11y: true, seo: true, ssl: true, mobile: false };

const noisyPage = (ok = true) => ({
  url: 'https://x.test/',
  ok,
  status: ok ? 200 : 404,
  loadMs: 9000,
  internalLinks: [],
  brokenImages: ['https://x.test/a.png'],
  jsErrors: ['boom'],
  vitals: { lcp: 9000, lcpRating: 'poor', cls: 0.4, clsRating: 'poor' },
});

test('Design Match reports none of the page’s own findings', () => {
  const types = atomicIssues({ checks: DESIGN_MATCH, pages: [noisyPage()] }).map((i) => i.type);
  assert.deepEqual(types, [], 'a broken, slow, error-throwing page is silent in this mode');
});

test('but a page that never answered is still reported', () => {
  // With everything else suppressed, a 404 would otherwise finish the run as a
  // pass with nothing in it — and the comparison it exists for cannot happen
  // either. This is why `load` is its own category.
  const types = atomicIssues({ checks: DESIGN_MATCH, pages: [noisyPage(false)] }).map((i) => i.type);
  assert.deepEqual(types, ['Page failed to load']);
});

test('every other mode still reports all of it', () => {
  const types = atomicIssues({ checks: FULL_AUDIT, pages: [noisyPage()] }).map((i) => i.type);
  assert.ok(types.includes('Broken image'));
  assert.ok(types.includes('JavaScript error'));
  assert.ok(types.includes('Slow load'));
  assert.ok(types.includes('Web Vitals'));
});

test('a run recorded before pageAudit existed is unchanged', () => {
  // Absent `checks` means a stored run from before this gate. Reading it as
  // "not audited" would make its findings vanish and the next run call them
  // repaired.
  const types = atomicIssues({ pages: [noisyPage()] }).map((i) => i.type);
  assert.ok(types.includes('Broken image'));
  assert.ok(types.includes('Slow load'));
});

test('mobile findings from before the check was switched off are retired', () => {
  // The pass no longer runs, so its stored findings must not be handed out:
  // compared against a run that has none they would read as repaired, and with
  // the check-aware diff they would instead sit in `ongoing` for ever. Hidden is
  // the only answer that is neither. db.getRunIssues applies this.
  assert.ok(isRetiredMobileKey('mobile|https://x.test/|overflow'));
  assert.ok(isRetiredMobileKey('mobile|viewport|viewport-zoom-disabled'));
  assert.ok(!isRetiredMobileKey('seo|https://x.test/|meta-description'));
  assert.ok(!isRetiredMobileKey('a11y|https://x.test/|contrast|h1'));
  // Not a prefix match on a longer word, and not tripped by junk.
  assert.ok(!isRetiredMobileKey('mobiles|x'));
  assert.ok(!isRetiredMobileKey(''));
  assert.ok(!isRetiredMobileKey(null));
});

test('issueCategory maps every prefix atomicIssues can produce', () => {
  // Guards the map against a new issue key arriving with no category: an
  // unmapped one silently opts out of the check-aware diff above.
  // `load` is its own category and the other four are not: Design Match reports
  // the design comparison and nothing about the page's images, scripts or
  // timings — but a page that never answered must still be reported, or the run
  // finishes as a pass with nothing in it.
  assert.equal(issueCategory('load|https://x.test/'), 'crawl');
  assert.equal(issueCategory('img|a|b'), 'pageAudit');
  assert.equal(issueCategory('js|a|b'), 'pageAudit');
  assert.equal(issueCategory('slow|a'), 'pageAudit');
  assert.equal(issueCategory('vitals|a|lcp'), 'pageAudit');
  assert.equal(issueCategory('a11y|a|b|c'), 'a11y');
  assert.equal(issueCategory('seo|a|b'), 'seo');
  assert.equal(issueCategory('ext|https://out.test/'), 'external');
  assert.equal(issueCategory('mobile|a|overflow'), 'mobile');
  assert.equal(issueCategory('tls|cert'), 'ssl');
  assert.equal(issueCategory('func|Cart page reachable'), 'func');
  assert.equal(issueCategory('nope|a'), null);
  assert.equal(issueCategory(''), null);
  assert.equal(issueCategory(null), null);
});

test('site-wide SEO rules stay silent when the run did not check SEO', () => {
  // Broken internal links are raised as SEO findings but are built from the
  // crawl, so they used to fire regardless of the switch — leaving the category
  // half-reported, which the diff above cannot reason about.
  const results = {
    pages: [
      { url: 'https://x.test/', ok: true, status: 200, internalLinks: ['https://x.test/dead'] },
      { url: 'https://x.test/dead', ok: false, status: 404, internalLinks: [] },
    ],
  };
  const withSeo = atomicIssues({ ...results, checks: { ...ALL_ON } });
  assert.ok(withSeo.some((i) => i.key.endsWith('broken-internal-link')));

  const withoutSeo = atomicIssues({ ...results, checks: { ...ALL_ON, seo: false } });
  assert.ok(!withoutSeo.some((i) => i.type === 'SEO'), 'no SEO findings when SEO was off');
  assert.ok(withoutSeo.some((i) => i.type === 'Page failed to load'), 'the crawl still reports');

  // A stored run from before `checks` existed keeps its findings unchanged.
  const legacy = atomicIssues(results);
  assert.ok(legacy.some((i) => i.key.endsWith('broken-internal-link')));
});

test('atomicIssues covers the new check categories', () => {
  const issues = atomicIssues({
    pages: [
      {
        url: 'https://x.test/p',
        ok: true,
        a11y: [{ id: 'color-contrast', impact: 'serious', target: 'div > p', help: 'Contrast too low' }],
        seo: [{ id: 'missing-title', detail: 'No <title>' }],
      },
    ],
    tls: { ok: false, daysLeft: 3, detail: 'Certificate expires in 3 days' },
  });
  const byType = Object.fromEntries(issues.map((i) => [i.type, i]));
  assert.ok(byType['Accessibility'], 'a11y violation becomes an issue');
  assert.ok(byType['SEO'], 'SEO finding becomes an issue');
  assert.ok(byType['Certificate'], 'TLS finding becomes an issue');
});

test('an accessibility issue is keyed on rule + element, so it survives re-runs', () => {
  const build = (impact) =>
    atomicIssues({
      pages: [{ url: 'https://x.test/p', ok: true, a11y: [{ id: 'color-contrast', impact, target: 'div > p' }] }],
    })[0].key;
  assert.equal(build('serious'), build('critical'), 'impact re-grading must not create a new issue');
});
