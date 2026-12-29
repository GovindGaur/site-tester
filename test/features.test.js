// Which areas can be switched off, and which endpoints go off with them.
//
// The path map is the part worth testing: it is what turns "hidden from the
// menu" into an actual refusal, and a pattern that is a shade too greedy or too
// narrow fails silently — either locking out something unrelated, or leaving a
// switched-off area reachable by anyone who kept the URL.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  FEATURES,
  GRANTABLE,
  HIDEABLE,
  LABELS,
  MENU_SETTING,
  blockedFeature,
  featureForPath,
  isGrantable,
  permissionsFor,
  readHidden,
  readPermissions,
  requiredPermission,
  sanitiseHidden,
  sanitisePermissions,
} from '../lib/features.js';

test('the way back in is not switchable', () => {
  // Hiding any of these would strand the last super admin: the dashboard is the
  // page the panel lives on, Users is how another super admin gets appointed,
  // and menu is the panel holding the switches themselves.
  for (const key of ['dashboard', 'users', 'menu', 'password', 'signout']) {
    assert.equal(HIDEABLE.includes(key), false, `${key} must not be hideable`);
  }
  assert.ok(HIDEABLE.length >= 7, 'the switchable areas are still listed');
});

test('every feature has a name to put in a refusal', () => {
  for (const key of HIDEABLE) {
    assert.equal(typeof LABELS[key], 'string', `${key} has no label`);
    assert.ok(LABELS[key].length > 0);
  }
});

test('each feature claims its own endpoints', () => {
  const cases = {
    // /api/autocompare and /api/comparereport.xlsx were here; both routes went
    // with the automated comparison, so a gate naming them would gate nothing.
    '/api/framecheck': 'compare',
    '/api/screenshot': 'compare',
    // A row button rather than a menu item — nav.ts carries it as `unlisted`.
    '/api/trends/3': 'trends',
    '/api/test-cases/all': 'allTests',
    '/api/library': 'library',
    '/api/library/12/apply': 'library',
    '/api/tests/12/save-to-library': 'library',
    // A site's own test cases, reached from the Tests button on its row, and
    // the Checklist those cases are marked off in. Same area as the library:
    // switching the Test library off takes all three.
    '/api/sites/3/tests': 'library',
    '/api/tests/12': 'library',
    '/api/runs/9/checklist': 'library',
    '/api/reviews': 'reviews',
    '/api/reviews/7': 'reviews',
    '/api/reviews/7/comments': 'reviews',
    '/api/reviews/comments/3': 'reviews',
    '/api/reviews-open-count': 'reviews',
    '/api/review-labels': 'reviews',
    '/api/review-labels/4': 'reviews',
    '/api/notify/settings': 'alerts',
    '/api/notify/test': 'alerts',
    '/api/gsheets/status': 'sheets',
    '/api/gsheets/settings': 'sheets',
    '/api/sites/3/gsheet-target': 'sheets',
    '/api/runs/9/gsheet': 'sheets',
  };
  for (const [path, expected] of Object.entries(cases)) {
    assert.equal(featureForPath(path), expected, path);
  }
});

test('a shared review link belongs to no feature', () => {
  // The guest side is the one part of this app a person without an account can
  // reach, and the token in the path is the whole credential. Those links are
  // already out with clients: switching the backoffice panel off must not break
  // a page somebody is halfway through commenting on.
  for (const path of [
    '/api/review/abc123def456',
    '/api/review/abc123def456/page',
    '/api/review/abc123def456/shot',
    '/api/review/abc123def456/comments',
    '/api/review/abc123def456/comments/9/status',
    '/api/site-proxy/abc123def456789012345678/checkout',
  ]) {
    assert.equal(featureForPath(path), null, path);
    assert.equal(blockedFeature(path, new Set(['reviews'])), null, path);
  }
});

test("the dashboard's own endpoints belong to no feature", () => {
  // Switching everything off must still leave a working dashboard — running a
  // site and reading its history are not part of any of this.
  // /api/runs/:id/report.xlsx in particular sits next to the two paths `sheets`
  // does claim, and /api/runs/:id/tests right beside /api/runs/:id/checklist,
  // which `library` does claim: a finished run's results must keep reading
  // after the area that produced its tests is switched off.
  const hidden = new Set(HIDEABLE);
  for (const path of [
    '/api/sites',
    '/api/sites/3',
    '/api/sites/3/run',
    '/api/sites/3/runs',
    '/api/runs/all',
    '/api/runs/state',
    '/api/runs/9/changes',
    '/api/runs/9/tests',
    '/api/runs/9/tests/2/shot',
    '/api/runs/9/design',
    '/api/runs/9/design/2/shot',
    '/api/runs/9/report.xlsx',
    '/api/users',
    '/api/users/2/password',
    '/api/auth/status',
    '/api/auth/password',
    '/api/menu',
  ]) {
    assert.equal(featureForPath(path), null, path);
    assert.equal(blockedFeature(path, hidden), null, path);
  }
});

test('the paths with "tests" in them are told apart', () => {
  // The narrowest place in the whole map. Five shapes that read alike, and the
  // split between the last two is what a person is doing rather than what the
  // path looks like: reading what a run found is reporting and stays, ticking a
  // manual case off is test-case work and goes. A missing `$` on `library`'s
  // /api/tests/:id would quietly swallow save-to-library, and a loose /tests
  // would take a finished run's results with it.
  assert.equal(featureForPath('/api/sites/3/tests'), 'library');
  assert.equal(featureForPath('/api/tests/12'), 'library');
  assert.equal(featureForPath('/api/tests/12/save-to-library'), 'library');
  assert.equal(featureForPath('/api/runs/9/checklist'), 'library');
  assert.equal(featureForPath('/api/runs/9/tests'), null);

  // What matters when the library is off: a site's test cases and the checklist
  // refuse, and the report that shows what those tests found does not.
  const hidden = new Set(['library']);
  assert.equal(blockedFeature('/api/sites/3/tests', hidden), 'library');
  assert.equal(blockedFeature('/api/tests/12', hidden), 'library');
  assert.equal(blockedFeature('/api/runs/9/checklist', hidden), 'library');
  assert.equal(blockedFeature('/api/runs/9/tests', hidden), null);
  assert.equal(blockedFeature('/api/runs/9/report.xlsx', hidden), null);
  // `allTests` is a separate switch — the catalogue can be off while a site's
  // own cases stay editable, and the other way round.
  assert.equal(blockedFeature('/api/sites/3/tests', new Set(['allTests'])), null);
  assert.equal(blockedFeature('/api/test-cases/all', hidden), null);
});

test('blockedFeature only blocks what is actually switched off', () => {
  const hidden = new Set(['sheets']);
  assert.equal(blockedFeature('/api/gsheets/status', hidden), 'sheets');
  assert.equal(blockedFeature('/api/library', hidden), null);
  assert.equal(blockedFeature('/api/gsheets/status', new Set()), null);
});

test('readHidden ignores anything it does not recognise', () => {
  assert.deepEqual([...readHidden('["sheets","alerts"]')], ['sheets', 'alerts']);
  // A key that was hideable in an older version, or a typo, would otherwise sit
  // in the row forever as a switch matching nothing.
  assert.deepEqual([...readHidden('["sheets","gsheetz"]')], ['sheets']);
  assert.deepEqual([...readHidden('["dashboard","users","menu"]')], []);
  assert.deepEqual([...readHidden('[1,null,{"a":1}]')], []);
});

test('readHidden treats a broken setting as nothing hidden', () => {
  // The safe way round: a corrupted row must not be able to hide the menu.
  for (const raw of [null, undefined, '', 'not json', '{"hidden":["sheets"]}', '"sheets"']) {
    assert.deepEqual([...readHidden(raw)], [], String(raw));
  }
});

test('sanitiseHidden drops non-features, dedupes and sorts', () => {
  assert.deepEqual(sanitiseHidden(['sheets', 'sheets', 'alerts']), ['alerts', 'sheets']);
  // The ones that matter: a request to hide these must not be stored as though
  // it had worked, because nothing would enforce it.
  assert.deepEqual(sanitiseHidden(['users', 'menu', 'dashboard']), []);
  assert.deepEqual(sanitiseHidden('sheets'), []);
  assert.deepEqual(sanitiseHidden(undefined), []);
  assert.deepEqual(sanitiseHidden([null, 7, 'library']), ['library']);
});

test('the setting key is stable', () => {
  // Renaming it would silently un-hide everything on the next deploy.
  assert.equal(MENU_SETTING, 'menu.hidden');
});

/* ---------------- Per-account grants ---------------- */

test('the administration areas can never be granted', () => {
  // Users and Menu & access decide who may do anything at all. A grant that
  // handed one of those out would make the role mean nothing, so they are
  // absent from GRANTABLE and requireSuperAdmin in server.js is what guards
  // them. `requests` is here as a retired key: the reset queue is gone, and a
  // stored grant naming it must still read as nothing.
  for (const key of ['users', 'menu', 'requests']) {
    assert.equal(isGrantable(key), false, `${key} must not be grantable`);
    assert.equal(GRANTABLE.includes(key), false, key);
  }
  // Pinned in sidebar order: the permission picker and the Users table read
  // this list back, so a reshuffle here reorders both.
  assert.deepEqual(GRANTABLE, [
    'compare',
    'trends',
    'allTests',
    'library',
    'reviews',
    'alerts',
    'sheets',
  ]);
});

test('every grantable area is also a switchable one', () => {
  // The switch is install-wide and the grant is per person; an area that could
  // be granted but not switched off would be a hole in Menu & access.
  for (const key of GRANTABLE) {
    assert.ok(HIDEABLE.includes(key), `${key} is grantable but not hideable`);
    assert.ok(FEATURES[key]?.length, `${key} claims no endpoints`);
  }
});

test('requiredPermission answers only for grantable paths', () => {
  assert.equal(requiredPermission('/api/library'), 'library');
  assert.equal(requiredPermission('/api/tests/12/save-to-library'), 'library');
  // Editing a site's own test cases needs the Test library grant too — it is
  // the same area, and the Tests button on the row goes with it.
  assert.equal(requiredPermission('/api/sites/3/tests'), 'library');
  assert.equal(requiredPermission('/api/tests/12'), 'library');
  assert.equal(requiredPermission('/api/runs/9/checklist'), 'library');
  assert.equal(requiredPermission('/api/runs/9/gsheet'), 'sheets');
  assert.equal(requiredPermission('/api/reviews-open-count'), 'reviews');
  assert.equal(requiredPermission('/api/trends/3'), 'trends');
  // Administration: a different question, asked by requireSuperAdmin.
  assert.equal(requiredPermission('/api/users'), null);
  assert.equal(requiredPermission('/api/menu'), null);
  // The dashboard, and the guest side, need no grant at all.
  assert.equal(requiredPermission('/api/sites'), null);
  assert.equal(requiredPermission('/api/runs/9/report.xlsx'), null);
  assert.equal(requiredPermission('/api/runs/9/tests'), null);
  assert.equal(requiredPermission('/api/review/abc123def456'), null);
});

test('a path is judged the way Express routes it, whatever its case or trailing slash', () => {
  // Express sends every one of these to the lowercase handler, so the gate has
  // to read them as that path too — or a capital letter walks past it.
  for (const path of ['/api/Reviews', '/api/REVIEWS', '/api/reviews/', '/API/Reviews//']) {
    assert.equal(requiredPermission(path), 'reviews', path);
    assert.equal(blockedFeature(path, new Set(['reviews'])), 'reviews', path);
  }
  assert.equal(requiredPermission('/api/Trends/3/'), 'trends');
  assert.equal(requiredPermission('/api/Test-cases/all'), 'allTests');
  assert.equal(requiredPermission('/api/Notify/settings'), 'alerts');
  assert.equal(requiredPermission('/api/Gsheets/status'), 'sheets');
  assert.equal(requiredPermission('/api/Runs/9/Checklist'), 'library');
  // Normalising must not widen anything: the dashboard stays ungated.
  assert.equal(requiredPermission('/api/Sites/'), null);
  assert.equal(requiredPermission('/api/runs/9/Tests'), null);
});

test('a super admin holds every grantable area whatever the column says', () => {
  const admin = { role: 'superadmin' };
  assert.deepEqual([...permissionsFor(admin, null)], GRANTABLE);
  assert.deepEqual([...permissionsFor(admin, '[]')], GRANTABLE);
  assert.deepEqual([...permissionsFor(admin, 'corrupt')], GRANTABLE);
  // ...and a plain account holds exactly what it was given.
  assert.deepEqual([...permissionsFor({ role: 'user' }, '["alerts"]')], ['alerts']);
  assert.deepEqual([...permissionsFor(null, '["alerts"]')], ['alerts']);
});

test('readPermissions fails closed', () => {
  // The cautious reading of a broken permission row is "fewer areas", never
  // more — an account with no grants still has the dashboard.
  assert.deepEqual([...readPermissions('["library","alerts"]')], ['library', 'alerts']);
  assert.deepEqual([...readPermissions('["users","menu","requests"]')], []);
  assert.deepEqual([...readPermissions('["library","nonsense"]')], ['library']);
  for (const raw of [null, undefined, '', 'not json', '{"a":1}', '[1,2]']) {
    assert.deepEqual([...readPermissions(raw)], [], String(raw));
  }
});

test('sanitisePermissions drops the ungrantable and keeps sidebar order', () => {
  // Stored in the order the menu shows them, because the Users table reads the
  // list back as chips and they should not appear in an order nothing uses.
  assert.deepEqual(sanitisePermissions(['sheets', 'compare', 'library']), [
    'compare',
    'library',
    'sheets',
  ]);
  assert.deepEqual(sanitisePermissions(['alerts', 'alerts']), ['alerts']);
  // The ones that matter: asking for these must not be stored as though it had
  // worked, because nothing downstream would honour it.
  assert.deepEqual(sanitisePermissions(['users', 'menu', 'requests']), []);
  assert.deepEqual(sanitisePermissions('library'), []);
  assert.deepEqual(sanitisePermissions(undefined), []);
  assert.deepEqual(sanitisePermissions([null, 7, {}, 'alerts']), ['alerts']);
});

test('the switch beats the grant', () => {
  // Both gates run, the switch first: an area switched off install-wide is
  // refused even to somebody holding the grant, and that is the more useful
  // refusal of the two — one is a decision about the install, the other about
  // them. server.js relies on this ordering; this pins the pieces it uses.
  const held = readPermissions('["library"]');
  assert.equal(held.has('library'), true);
  assert.equal(blockedFeature('/api/library', new Set(['library'])), 'library');
});

test('switching an area off does not edit anybody’s grants', () => {
  // The switch and the grant answer different questions, and only the switch is
  // reversible from the panel. sanitisePermissions is what every save runs
  // through, and it is deliberately blind to `menu.hidden`: an account granted
  // the test library before the library was switched off still holds it, and
  // gets it back the moment the area returns.
  //
  // This matters because the Users panel no longer offers a switched-off area as
  // a chip — so the grant has nothing on screen to keep it alive, and the only
  // thing standing between it and a silent deletion is that neither side filters
  // by `hidden`. If a save ever started dropping them, editing an unrelated
  // field would quietly strip access nobody asked to remove.
  assert.deepEqual(sanitisePermissions(['library', 'alerts']), ['library', 'alerts']);
  assert.deepEqual([...readPermissions('["library","alerts"]')], ['library', 'alerts']);
});

test('the permission picker offers switched-on areas but edits the whole list', () => {
  // Same kind of two-file invariant as the nav.ts checks: AreaChips in the Users
  // panel draws a chip per area and rebuilds the account's grants from a list
  // when one is clicked. Those are two different lists, and they must stay two.
  //
  // Drawing from `offerable` is the point — a switched-off area is not a choice
  // anyone can meaningfully make. Rebuilding from `grantable` is what stops that
  // being destructive: rebuild from the drawn chips instead and every grant for
  // a switched-off area disappears the instant any other chip is clicked, with
  // the save making it permanent and nothing on screen having said so.
  const src = readFileSync(
    new URL('../web/components/dashboard/AccountPanels.tsx', import.meta.url),
    'utf8'
  );
  assert.match(
    src,
    /const offerable = grantable\.filter\(\(key\) => !hidden\.includes\(key\)\)/,
    'AreaChips no longer derives the offered areas by dropping the switched-off ones'
  );
  assert.match(
    src,
    /\{offerable\.map\(\(key\) => \{/,
    'AreaChips no longer draws its chips from the offered areas'
  );
  assert.match(
    src,
    /onChange\(grantable\.filter\(/,
    'AreaChips rebuilds the grants from something other than the full grantable list — ' +
      'held grants for switched-off areas will be dropped on the next click'
  );
  assert.doesNotMatch(
    src,
    /onChange\(offerable\.filter\(/,
    'AreaChips rebuilds the grants from the offered areas only — that drops held grants'
  );
});

test('the sidebar and the path map agree on which keys are grantable', () => {
  // Same two-file invariant as the hideable check below: nav.ts flags the items
  // a super admin may hand out, GRANTABLE here says which endpoints come with
  // each. A flag with no entry would show the item and leave its API open to
  // anybody signed in.
  const nav = readFileSync(new URL('../web/components/shell/nav.ts', import.meta.url), 'utf8');
  const flagged = nav.match(/grantable: true/g) || [];
  assert.equal(
    flagged.length,
    GRANTABLE.length,
    `nav.ts flags ${flagged.length} grantable items, lib/features.js lists ${GRANTABLE.length}`
  );
  for (const key of GRANTABLE) {
    assert.ok(nav.includes(`key: '${key}'`), `nav.ts has no item with key '${key}'`);
  }
  // And no item is both: an administration area is never handed out, and a
  // grantable one is never withheld by role alone.
  const both = nav.match(/superAdmin: true,\s*grantable: true|grantable: true,\s*superAdmin: true/g);
  assert.equal(both, null, 'an item is either grantable or a super admin’s, not both');
});

test('the sidebar and the path map agree on which keys are hideable', () => {
  // Two files, one set of keys: nav.ts flags the items a super admin may switch
  // off, and FEATURES here says which endpoints go off with each. A `hideable`
  // item with no entry here would hide the menu item and leave the API open —
  // the exact failure this whole file exists to prevent — so the two lists are
  // checked against each other rather than trusted to be kept in step by hand.
  const nav = readFileSync(new URL('../web/components/shell/nav.ts', import.meta.url), 'utf8');
  const flagged = nav.match(/hideable: true/g) || [];
  assert.equal(
    flagged.length,
    HIDEABLE.length,
    `nav.ts flags ${flagged.length} hideable items, lib/features.js lists ${HIDEABLE.length}`
  );
  for (const key of HIDEABLE) {
    assert.ok(nav.includes(`key: '${key}'`), `nav.ts has no item with key '${key}'`);
  }
  // And nothing claims paths without being offered as a switch.
  assert.deepEqual([...HIDEABLE].sort(), Object.keys(FEATURES).sort());
});

test('an unlisted item is a switch, not a destination', () => {
  // `unlisted` exists so a control that is not in the menu — the Trends button
  // on a site row — can still be switched off, because Menu & access is built
  // from nav.ts. The sidebar drops these, so one carrying an `href` or a
  // `panel` would be a place nothing could reach: the item would look like a
  // destination to whoever added it, and simply never appear.
  const nav = readFileSync(new URL('../web/components/shell/nav.ts', import.meta.url), 'utf8');
  // One chunk per item, from its key to the start of the next.
  const items = nav.split(/key: '/).slice(1);
  const unlisted = items.filter((chunk) => /unlisted: true/.test(chunk));
  assert.ok(unlisted.length > 0, 'nav.ts has no unlisted item — has the flag been dropped?');
  for (const chunk of unlisted) {
    const key = chunk.slice(0, chunk.indexOf("'"));
    assert.ok(!/^\s*href:/m.test(chunk), `unlisted item '${key}' has an href`);
    assert.ok(!/^\s*panel:/m.test(chunk), `unlisted item '${key}' has a panel`);
    // Being unlisted only makes sense for something that can be switched off.
    assert.ok(/hideable: true/.test(chunk), `unlisted item '${key}' is not hideable`);
  }
});
