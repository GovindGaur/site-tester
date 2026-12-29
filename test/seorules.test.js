// The SEO rule catalogue and the grouping the dashboard renders from.
//
// Two things are worth guarding here. First, that every check the crawl can
// raise has a catalogue entry — a rule added to auditSeo() without one would
// otherwise appear on the dashboard as its own id with no severity and no
// advice. Second, that the grouping counts new, fixed and still-open correctly:
// those numbers are what someone reads to decide whether their change worked.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  SEO_RULES,
  SEVERITIES,
  describeSeoIssue,
  groupSeoIssues,
  ruleFor,
  ruleHeadline,
  categoriesOf,
} from '../lib/seorules.js';

/* ---------------- The catalogue ---------------- */

// auditSeo() runs inside the browser, so its rule ids cannot be imported —
// they are read out of the source instead. Every `add('<id>', …)` in the audit
// is a check that can reach the dashboard.
const auditIds = () => {
  const src = readFileSync(new URL('../lib/audits.js', import.meta.url), 'utf8');
  const seo = src.slice(src.indexOf('export async function auditSeo'));
  const body = seo.slice(0, seo.indexOf('/* ---------------- Core Web Vitals'));
  return [...new Set([...body.matchAll(/\badd\(\s*'([a-z0-9-]+)'/g)].map((m) => m[1]))];
};

test('every check auditSeo can raise has a catalogue entry', () => {
  const missing = auditIds().filter((id) => !SEO_RULES[id]);
  assert.deepEqual(missing, [], `lib/seorules.js has no entry for: ${missing.join(', ')}`);
});

test('the site-wide duplicate checks are classified too', () => {
  for (const id of ['duplicate-title', 'duplicate-description']) {
    assert.ok(SEO_RULES[id], `${id} is missing from the catalogue`);
  }
  // The severities the requirements asked for specifically.
  assert.equal(SEO_RULES['duplicate-title'].severity, 'critical');
  assert.equal(SEO_RULES['duplicate-description'].severity, 'warning');
  assert.equal(SEO_RULES['missing-h1'].severity, 'critical');
  assert.equal(SEO_RULES['missing-alt'].severity, 'warning');
});

test('every entry is complete and uses a known severity', () => {
  for (const [id, rule] of Object.entries(SEO_RULES)) {
    assert.ok(SEVERITIES.includes(rule.severity), `${id} has severity "${rule.severity}"`);
    assert.ok(rule.category, `${id} has no category`);
    assert.ok(rule.why, `${id} has no "why it matters"`);
    assert.ok(rule.fix, `${id} has no fix advice`);
    assert.ok(rule.many.includes('{n}'), `${id}'s plural headline never states the count`);
    assert.ok(!rule.one.includes('{n}'), `${id}'s singular headline should read "1 page…"`);
    // The one-per-page phrasing, where a rule has one. It exists to avoid
    // printing the same number twice, so it must name the pages and not `{n}`.
    if (rule.same) {
      assert.ok(rule.same.includes('{pages}'), `${id}'s "same" headline never states the pages`);
      assert.ok(!rule.same.includes('{n}'), `${id}'s "same" headline repeats the count`);
    }
    // The short name labels a row that is already about one page, so it must
    // not talk about pages itself. Digits are fine — "No H1 heading" is a name,
    // "3 pages have no H1" is a headline.
    assert.ok(rule.name, `${id} has no short name`);
    assert.ok(!/\bpages?\b/i.test(rule.name), `${id}'s name "${rule.name}" counts pages`);
  }
});

// A page's own issue list labels rows with the short name and needs the rule's
// severity and advice alongside, without the "N pages" framing.
test('describeSeoIssue folds the catalogue into a single finding', () => {
  const out = describeSeoIssue({
    key: 'seo|https://x.test/a|empty-meta-description',
    type: 'SEO',
    url: 'https://x.test/a',
    detail: 'Meta description is present but empty',
  });
  assert.equal(out.ruleId, 'empty-meta-description');
  assert.equal(out.name, 'Empty meta description');
  assert.equal(out.severity, 'warning');
  assert.equal(out.category, 'Meta tags');
  assert.ok(out.fix, 'carries the fix advice');
  assert.equal(out.detail, 'Meta description is present but empty', 'and keeps the original issue');
});

test('describeSeoIssue still names an unclassified rule', () => {
  const out = describeSeoIssue({ key: 'seo|https://x.test/a|brand-new-check', type: 'SEO' });
  assert.equal(out.ruleId, 'brand-new-check');
  assert.equal(out.severity, 'warning');
  assert.ok(out.name, 'an unclassified rule still gets a usable label');
});

test('headlines read as sentences at one page and at many', () => {
  assert.equal(ruleHeadline('missing-meta-description', 1), "1 page doesn't have a meta description");
  assert.equal(ruleHeadline('missing-meta-description', 45), "45 pages don't have meta descriptions");
});

// A check the crawl grows before anybody writes copy for it must still be
// visible — silently dropping it would make the dashboard lie about being a
// complete list.
test('an unclassified rule still renders rather than disappearing', () => {
  const rule = ruleFor('some-future-check');
  assert.equal(rule.severity, 'warning');
  assert.equal(rule.category, 'Other');
  assert.ok(rule.unclassified);
  assert.match(ruleHeadline('some-future-check', 3), /3 pages failed the "some-future-check" check/);
});

test('categoriesOf lists the areas in use, catalogue order first', () => {
  assert.deepEqual(categoriesOf(['missing-alt', 'missing-title', 'missing-h1']), [
    'Meta tags',
    'Content',
    'Images',
  ]);
});

/* ---------------- Grouping ---------------- */

const issue = (url, rule) => ({ key: `seo|${url}|${rule}`, type: 'SEO', url, detail: rule });

test('issues collapse into one row per check, worst severity first', () => {
  const out = groupSeoIssues({
    current: [
      issue('https://s.test/a', 'missing-meta-description'),
      issue('https://s.test/b', 'missing-meta-description'),
      issue('https://s.test/c', 'missing-meta-description'),
      issue('https://s.test/a', 'missing-h1'),
      issue('https://s.test/a', 'long-title'),
    ],
  });

  assert.deepEqual(
    out.rules.map((r) => [r.id, r.count]),
    [
      ['missing-h1', 1],
      ['missing-meta-description', 3],
      ['long-title', 1],
    ],
    'critical first, then the bigger warning, then the notice'
  );
  assert.equal(out.rules[1].headline, "3 pages don't have meta descriptions");
  // Chips count checks; the two page numbers are reported separately so neither
  // has to be inferred from the other.
  assert.deepEqual(out.counts, {
    critical: 1,
    warning: 1,
    notice: 1,
    rules: 3,
    issues: 5,
    pages: 3,
    fixed: 0,
  });
});

test('a page is "new" only when the previous version did not have it', () => {
  const out = groupSeoIssues({
    current: [issue('https://s.test/a', 'missing-h1'), issue('https://s.test/b', 'missing-h1')],
    previous: [issue('https://s.test/a', 'missing-h1')],
  });

  const rule = out.rules[0];
  assert.equal(rule.count, 2);
  assert.equal(rule.newCount, 1);
  assert.deepEqual(
    rule.pages.map((p) => [p.url, p.state]),
    [
      ['https://s.test/b', 'new'],
      ['https://s.test/a', 'open'],
    ],
    'new pages sort above ones that were already failing'
  );
});

test('a check still failing elsewhere reports its partial fixes on the row', () => {
  const out = groupSeoIssues({
    current: [issue('https://s.test/a', 'missing-h1')],
    previous: [issue('https://s.test/a', 'missing-h1'), issue('https://s.test/b', 'missing-h1')],
  });

  assert.equal(out.rules[0].count, 1);
  assert.equal(out.rules[0].fixedCount, 1);
  assert.deepEqual(out.fixed, [], 'the check itself is not fixed while a page still fails it');
  assert.equal(out.counts.fixed, 1);
});

test('a check nothing fails any more moves to the fixed list', () => {
  const out = groupSeoIssues({
    current: [issue('https://s.test/a', 'missing-h1')],
    previous: [issue('https://s.test/a', 'missing-h1'), issue('https://s.test/b', 'noindex')],
  });

  assert.deepEqual(
    out.fixed.map((f) => [f.id, f.count]),
    [['noindex', 1]]
  );
  assert.ok(!out.rules.some((r) => r.id === 'noindex'), 'and is gone from the outstanding rules');
});

test('the trend carries one point per historical run, per rule', () => {
  const out = groupSeoIssues({
    current: [issue('https://s.test/a', 'missing-h1')],
    history: [
      { version: '0.1', keys: ['seo|https://s.test/a|missing-h1', 'seo|https://s.test/b|missing-h1'] },
      { version: '0.2', keys: ['seo|https://s.test/a|missing-h1'] },
    ],
  });

  assert.deepEqual(out.rules[0].trend, [
    { version: '0.1', count: 2 },
    { version: '0.2', count: 1 },
  ]);
});

// URLs are the one part of a key that is not ours to control. Reading the rule
// off the end keeps a stray pipe in a query string from shifting it.
test('the rule is read off the end of the key, not by position', () => {
  const out = groupSeoIssues({
    current: [
      { key: 'seo|https://s.test/a?f=x|y|missing-h1', type: 'SEO', url: 'https://s.test/a?f=x|y' },
    ],
  });
  assert.equal(out.rules[0].id, 'missing-h1');
  assert.equal(out.rules[0].severity, 'critical');
});

test('a clean version groups to nothing without throwing', () => {
  const out = groupSeoIssues({});
  assert.deepEqual(out.rules, []);
  assert.deepEqual(out.fixed, []);
  assert.equal(out.counts.rules, 0);
});

/* ---------------- The two checks that are not SEO ----------------
 *
 * Broken images and broken external links are grouped by this same code, from
 * keys that carry no rule id at all. What is guarded here is the arithmetic
 * those keys make possible to get wrong: an image is keyed per page *and* src,
 * so counting images as pages overstates the site's coverage, and a dead link
 * is keyed on somebody else's URL, which is not a page of this site in any
 * sense. */

const brokenImage = (page, src) => ({
  key: `img|${page}|${src}`,
  type: 'Broken image',
  url: page,
  detail: src,
});

const brokenLink = (url) => ({
  key: `ext|${url}`,
  type: 'Broken external link',
  url,
  detail: 'Returned status 404',
});

test('broken images collapse into one check, counted as images over pages', () => {
  const out = groupSeoIssues({
    current: [
      brokenImage('https://s.test/a', 'https://s.test/1.jpg'),
      brokenImage('https://s.test/a', 'https://s.test/2.jpg'),
      brokenImage('https://s.test/a', 'https://s.test/3.jpg'),
      brokenImage('https://s.test/b', 'https://s.test/4.jpg'),
    ],
  });

  assert.equal(out.rules.length, 1, 'four findings, one thing to fix');
  const [rule] = out.rules;
  assert.equal(rule.id, 'broken-image');
  assert.equal(rule.severity, 'critical');
  assert.equal(rule.count, 4);
  assert.equal(rule.pageCount, 2);
  // Both numbers, because they are different numbers and the difference is the
  // difference between four fixes and one template.
  assert.equal(rule.headline, '4 broken images across 2 pages');
  // But never the same number twice — one image per page is the common case,
  // and "7 broken images across 7 pages" reads as a counting error.
  const evenly = groupSeoIssues({
    current: [
      brokenImage('https://s.test/a', 'https://s.test/1.jpg'),
      brokenImage('https://s.test/b', 'https://s.test/2.jpg'),
    ],
  });
  assert.equal(evenly.rules[0].headline, '2 pages have a broken image');
  assert.equal(rule.unit.many, 'broken images');
  // The summary's "failing across N pages" must not count an image as a page.
  assert.equal(out.counts.pages, 2);
  assert.equal(out.counts.issues, 4);
});

test('one broken image on one page still reads as a page', () => {
  const out = groupSeoIssues({
    current: [brokenImage('https://s.test/a', 'https://s.test/1.jpg')],
  });
  assert.equal(out.rules[0].headline, '1 page has a broken image');
});

test('a broken link is counted in links, and claims no pages at all', () => {
  const out = groupSeoIssues({
    current: [brokenLink('https://other.test/gone'), brokenLink('https://other.test/dead')],
  });

  const [rule] = out.rules;
  assert.equal(rule.id, 'broken-external-link');
  assert.equal(rule.count, 2);
  assert.equal(rule.headline, '2 external links are broken');
  assert.equal(rule.unit.many, 'broken links');
  // Null, not 0 — the drill-down lists addresses on other people's servers, and
  // a 0 under a column headed Pages reads as "no pages affected" rather than
  // "pages are not what this counts".
  assert.equal(rule.pageCount, null);
  // And the summary line does not claim the audit covered other people's URLs.
  assert.equal(out.counts.pages, 0);
});

// The failure this guards: `seo|<url>|<rule>` is read from the end, and an image
// key ends in the image address — so every broken image would have become a
// check of its own, named after a .jpg, and the grouping would have changed
// nothing.
test('an image key groups by its prefix, not by the address on the end', () => {
  const out = groupSeoIssues({
    current: [
      brokenImage('https://s.test/a', 'https://cdn.test/one.jpg'),
      brokenImage('https://s.test/b', 'https://cdn.test/two.jpg'),
    ],
  });
  assert.equal(out.rules.length, 1);
  assert.equal(out.rules[0].id, 'broken-image');
});

test('new and fixed are counted across the audit types too', () => {
  const out = groupSeoIssues({
    current: [
      brokenImage('https://s.test/a', 'https://s.test/1.jpg'),
      brokenImage('https://s.test/b', 'https://s.test/2.jpg'),
      issue('https://s.test/a', 'missing-h1'),
    ],
    previous: [
      brokenImage('https://s.test/a', 'https://s.test/1.jpg'),
      brokenImage('https://s.test/c', 'https://s.test/3.jpg'),
      brokenLink('https://other.test/gone'),
    ],
  });

  const image = out.rules.find((r) => r.id === 'broken-image');
  assert.equal(image.newCount, 1, 'the b/2.jpg pairing was not there before');
  assert.equal(image.fixedCount, 1, 'the c/3.jpg one has gone');

  // Nothing fails the link check any more, so it moves to the fixed list — and
  // is headlined in its own unit rather than in pages.
  assert.deepEqual(
    out.fixed.map((f) => [f.id, f.headline]),
    [['broken-external-link', '1 external link is broken']]
  );
  assert.equal(out.counts.fixed, 2);
});
