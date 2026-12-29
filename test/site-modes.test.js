import test from 'node:test';
import assert from 'node:assert/strict';

import { BUILTIN_TESTS, builtinTestsForMode, MODES, SITE_MODES, resolveMode } from '../lib/tester.js';

// Two modes were removed from the *site* coverage options without being removed
// from the engine, and these tests exist to keep that split explicit — anyone
// deleting either from MODES to "finish the job" breaks something quiet.
//
// `single`: nothing calls it any more. Manual QA ran a page QA pass on it while
// it also did an automated Figma comparison; that comparison became the Design
// Match site mode and the screen kept only what a person does. It survives for
// the same reason `links` does — stored runs carry it and resolveMode still has
// to answer for them.
//
// `links`: runs recorded while Broken links only was a setting still carry
// `mode: 'links'` in their stored results. lib/issues.js reads that to rebuild
// their issue list and the Reaudit button replays their pages through
// `auditOnePage({ linksOnly })`. Drop it from the engine and those old runs
// change what they report, which is the false-fixed flood the removal was
// meant to prevent.

test('the engine still knows single-page mode, for the runs that recorded it', () => {
  // The reason changed when Manual QA stopped running it, and the guard is only
  // worth keeping if it says something true: this is about stored runs now, not
  // about a live caller.
  assert.ok(MODES.includes('single'), 'stored runs carrying mode:"single" are read back through resolveMode');
  assert.equal(resolveMode('single'), 'single');
});

test('the engine still knows links mode, because stored runs are read back through it', () => {
  assert.ok(MODES.includes('links'), 'removing this changes what pre-existing runs report');
});

test('a site cannot be set to single-page or broken-links mode', () => {
  assert.ok(!SITE_MODES.includes('single'));
  assert.ok(!SITE_MODES.includes('links'));
  assert.deepEqual(SITE_MODES, ['full', 'functionality', 'seo', 'page']);
});

test('page is a site mode, a real engine mode, and does not crawl', () => {
  assert.ok(SITE_MODES.includes('page'));
  assert.ok(MODES.includes('page'));
  assert.equal(resolveMode('page'), 'page');
});

test('every mode selects the right amount of the built-in suite', () => {
  // `page` shipped without a branch here and fell through to the full twelve
  // while the run recorded `checks.func === false`. That combination is worse
  // than either alone: the tests cost their time, and the next full run reads
  // their absence as twelve findings repaired.
  //
  // Asserted against the engine's own exported selection, not a copy of its
  // logic — a copy would have agreed with the bug.
  assert.equal(builtinTestsForMode('page').length, 0, 'a page is not a shop');
  assert.equal(builtinTestsForMode('links').length, 0);
  assert.deepEqual(
    builtinTestsForMode('seo').map((t) => t.name),
    ['robots.txt & XML sitemap']
  );
  assert.equal(builtinTestsForMode('full').length, BUILTIN_TESTS.length);
  assert.equal(builtinTestsForMode('functionality').length, BUILTIN_TESTS.length);
  // So the zero-length assertions above are testing something.
  assert.ok(BUILTIN_TESTS.length >= 12);
});

test('an unknown mode gets the whole suite rather than silently none', () => {
  // The failure that is noticed beats the one that is not: a mode nobody taught
  // this function about running everything is obvious, running nothing is not.
  assert.equal(builtinTestsForMode('nonsense').length, BUILTIN_TESTS.length);
  assert.equal(builtinTestsForMode(undefined).length, BUILTIN_TESTS.length);
});

test('page mode is not the same thing as single mode', () => {
  // Both visit one URL. `single` runs a detected subset of the suite and is what
  // Manual QA's own QA run uses, so the two must not be collapsed: widening or
  // narrowing one would change the other underneath it.
  assert.ok(MODES.includes('single') && MODES.includes('page'));
  assert.ok(!SITE_MODES.includes('single'));
});

test('seo is a site mode and a real engine mode', () => {
  assert.ok(SITE_MODES.includes('seo'));
  assert.ok(MODES.includes('seo'));
  assert.equal(resolveMode('seo'), 'seo');
});

test('SEO mode has exactly one built-in test to run', () => {
  // The mode picks its functionality tests by group rather than by name, so
  // this is what says the catalogue still has that group and has not grown a
  // second member without somebody deciding SEO mode should run it too.
  const seoGroup = BUILTIN_TESTS.filter((t) => t.group === 'SEO');
  assert.equal(seoGroup.length, 1);
  assert.equal(seoGroup[0].name, 'robots.txt & XML sitemap');
  assert.ok(BUILTIN_TESTS.length > seoGroup.length, 'the other tests exist and are skipped');
});

test('every site mode is a real engine mode', () => {
  // The narrower list must stay a subset, or a site could be saved with a mode
  // the engine will not recognise and resolveMode() would silently downgrade.
  for (const mode of SITE_MODES) assert.ok(MODES.includes(mode), `${mode} is not an engine mode`);
});

test('the exact call Compare makes still resolves to single', () => {
  // server.js: runTests({ url: pageUrl, singlePage: true, emit: () => {} })
  // No `mode` is passed at all, so the boolean is the only thing deciding.
  assert.equal(resolveMode(undefined, true), 'single');
  assert.equal(resolveMode('single'), 'single');
});

test('resolveMode is unchanged for everything else', () => {
  assert.equal(resolveMode(undefined, false), 'full');
  assert.equal(resolveMode(undefined), 'full');
  assert.equal(resolveMode('full'), 'full');
  assert.equal(resolveMode('functionality'), 'functionality');
  // Still resolves, and must: a stored run carrying this mode is re-read, not
  // re-validated. See the note at the top of this file.
  assert.equal(resolveMode('links'), 'links');
  // An unknown mode falls back rather than throwing, exactly as before.
  assert.equal(resolveMode('nonsense'), 'full');
  assert.equal(resolveMode('nonsense', true), 'single');
});
