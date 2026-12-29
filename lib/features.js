// Which parts of the app can be switched off, and what each part owns.
//
// A super admin turns a feature off from Administration → Menu & access. That
// answers two different questions, and only one of them is cosmetic:
//
//   - the sidebar's: "should this item be on screen?" The labels, icons and
//     grouping live in web/components/shell/nav.ts; the keys below are the join
//     between that list and this one, so a key added here needs the matching
//     `hideable` item there (and vice versa) or the switch has nothing to hide.
//   - the API's: "may this request run at all?" Hiding a menu item is
//     decoration — a bookmark, a hand-typed ?panel=, or a fetch from devtools
//     reaches the endpoint regardless. So every feature names the paths it owns
//     and server.js refuses them outright while the feature is off.
//
// Deliberately absent: the guest review endpoints (/api/review/:token…). Those
// share links are already out with clients and the token in one is the whole
// credential — switching the backoffice panel off must not break a page a client
// is halfway through commenting on. `reviews` below covers the /api/reviews*
// side only, which is ours.

/** Where the hidden list is stored, as JSON, in the settings table. */
export const MENU_SETTING = 'menu.hidden';

// The paths each feature owns. Anchored patterns rather than string prefixes:
// `/api/reviews` and `/api/reviews-open-count` are different features' business
// in the making, and a loose prefix would quietly swallow the next endpoint that
// happens to start with the same letters.
//
// `library` is where the anchoring earns its keep. Four shapes read alike and
// do not all belong to it: `/api/tests/12` is one of a site's own test cases,
// `/api/tests/12/save-to-library` copies that case out to the shared library,
// and `/api/runs/12/checklist` is where a version's manual cases get marked off
// — all three are the library's. `/api/runs/12/tests` is not: that is a
// finished run's results, and a report must keep reading after the area that
// produced its tests is switched off. Drop a `$` and one starts answering for
// another.
//
// The line between the last two is what a person is doing rather than what the
// path looks like: reading what a run found is reporting, and ticking a manual
// case off is test-case work.
export const FEATURES = {
  // `/api/comparepage` mints the key the page pane's live frame is served
  // against. Not the GET that serves it — that one is authorised by the key in
  // its path and is public, like a review share link, because the frame is on a
  // second origin and sends no session cookie.
  // `/api/comparecomments` is the pane's pins. They are stored as review
  // comments, but the screen they are left on is this one — switching Compare
  // off takes the way of leaving them with it, and what was already said stays
  // readable under Visual feedback, which is that area's to show.
  compare: [
    // `autocompare` and `comparereport.xlsx` were here until the automated
    // comparison moved to Automated QA's Design Match mode. The screen itself
    // stays — the design beside the page, and the pins on it — so the feature
    // and its remaining routes stay with it.
    /^\/api\/(framecheck|screenshot|comparepage|comparecomments)$/,
    // Resolving one, which is its own route for the reason given where it is
    // defined: the /api/reviews equivalent belongs to Visual feedback and goes
    // off with it, and the thread card is drawn here.
    /^\/api\/comparecomments\/\d+\/status$/,
  ],
  // The Trends button on a site row. No menu item to hide — it is a row button,
  // and nav.ts carries it as `unlisted` purely so the switch exists.
  trends: [/^\/api\/trends\/\d+$/],
  allTests: [/^\/api\/test-cases\/all$/],
  library: [
    /^\/api\/library(\/|$)/,
    /^\/api\/tests\/\d+\/save-to-library$/,
    // A site's own test cases, reached from the Tests button on its row. Test
    // cases are one area rather than two: switching the library off takes the
    // per-site list with it, because keeping the list while removing the
    // templates it draws from leaves half a feature. See the Tests button in
    // web/components/dashboard/DashboardPage.tsx, which goes off with these.
    /^\/api\/sites\/\d+\/tests$/,
    /^\/api\/tests\/\d+$/,
    // Marking a version's manual cases Pass/Fail/Skip — the Checklist button
    // under a report. Those cases only exist because the area does, so with it
    // off there is nothing left to tick off. What was already marked stays
    // readable under Test results, which is a report and not this area's.
    /^\/api\/runs\/\d+\/checklist$/,
  ],
  reviews: [/^\/api\/reviews(\/|$)/, /^\/api\/reviews-open-count$/, /^\/api\/review-labels(\/|$)/],
  alerts: [/^\/api\/notify(\/|$)/],
  sheets: [
    /^\/api\/gsheets(\/|$)/,
    /^\/api\/sites\/\d+\/gsheet-target$/,
    // The per-run "Create sheet" button in a site's version history. It is on
    // the dashboard rather than in the panel, but it is the Sheets integration
    // doing the work, so it goes off with it.
    /^\/api\/runs\/\d+\/gsheet$/,
  ],
};

// Enough of a name to put in a refusal, so a stale bookmark answers "Google
// Sheets is switched off" rather than a bare 403. The sidebar's own wording
// (and its grouping and hints) stays in nav.ts — this is only for the message.
export const LABELS = {
  compare: 'Manual QA',
  trends: 'Trends',
  allTests: 'All test cases',
  library: 'Test library',
  reviews: 'Visual feedback',
  alerts: 'Alerts',
  sheets: 'Google Sheets',
};

/**
 * Everything that may be switched off — which is to say, everything except the
 * way back in. Dashboard, Users, Menu & access, Password and Sign out are not
 * in FEATURES on purpose: hiding the panel that holds the switches, or the one
 * that appoints another super admin, would lock the last admin out of their own
 * install with no route back short of editing the database by hand.
 */
export const HIDEABLE = Object.keys(FEATURES);

const isHideable = (key) => Object.prototype.hasOwnProperty.call(FEATURES, key);

/**
 * The areas a plain account can be *given*, one person at a time, from the
 * Users panel. Everything else in FEATURES is a super admin's outright.
 *
 * The split is between doing the work and administering the tool. Comparing a
 * page against Figma, reading a site's trends, keeping the test library,
 * collecting client feedback, wiring up alerts and sheets — that is the job,
 * and somebody can be handed one without being handed the keys. Users and
 * Menu & access decide who may do anything at all, and a grant that could hand
 * those out would make the role meaningless.
 *
 * Every hideable non-administration area belongs here, and not only so it can
 * be handed out: useAccess().can() in the web app answers from this list, so an
 * area left out of it reads as "nobody holds this" — including a super admin,
 * who would then lose the control the switch was supposed to leave alone.
 *
 * Ordered as the sidebar orders them, because that is the order the permission
 * picker and the Users table show.
 */
export const GRANTABLE = [
  'compare',
  'trends',
  'allTests',
  'library',
  'reviews',
  'alerts',
  'sheets',
];

const GRANTABLE_SET = new Set(GRANTABLE);

/** Is this area one a plain account can hold? */
export const isGrantable = (key) => GRANTABLE_SET.has(key);

/**
 * A plain account's stored grants, read back as a Set. Same forgiving rules as
 * readHidden(): unrecognised keys are dropped, and a broken value reads as no
 * grants — which leaves that person with the dashboard, the thing everybody
 * has. Failing closed is right here: the cautious reading of a corrupt
 * permission row is "fewer areas", never "more".
 *
 * An account with no grants at all is not a broken state. It is the default,
 * and it is what every account created before this column existed reads as.
 */
export function readPermissions(raw) {
  return readKeyList(raw, isGrantable);
}

/**
 * Clean a list submitted by the Users panel, ready to store. Anything that is
 * not grantable is dropped rather than refused — and the ones that matter are
 * `users` and `menu`: a request to grant one of those must not be stored as
 * though it had worked, because nothing would honour it.
 */
export function sanitisePermissions(list) {
  const seen = new Set();
  for (const key of Array.isArray(list) ? list : []) {
    if (typeof key === 'string' && isGrantable(key)) seen.add(key);
  }
  // In sidebar order rather than sorted alphabetically: this list is read back
  // as chips in the Users table, and they should sit in the order the menu puts
  // them in rather than in an order nothing else in the app uses.
  return GRANTABLE.filter((key) => seen.has(key));
}

// Spelled out rather than imported from db.js: this module is the one both the
// server and the tests read, and it should not need the database open to answer
// a question about a role name.
const SUPERADMIN = 'superadmin';

/**
 * What this caller may reach, as the API asks it. A super admin holds every
 * grantable area implicitly — there is no list to keep in step with the code,
 * and no way for an admin to end up locked out of an area by an empty column.
 */
export const permissionsFor = (user, raw) =>
  user && user.role === SUPERADMIN ? new Set(GRANTABLE) : readPermissions(raw);

/**
 * The grant a path requires, or null if it needs none. Only grantable areas
 * answer: a path belonging to a super-admin-only feature returns null, because
 * "is this person a super admin" is a different question and requireSuperAdmin
 * in server.js is what asks it.
 */
export function requiredPermission(path) {
  const key = featureForPath(path);
  return key && isGrantable(key) ? key : null;
}

/**
 * Read the stored list back as a Set.
 *
 * Anything unrecognised is dropped rather than kept: a key that was hideable in
 * an older version would otherwise sit in the row forever, matching nothing and
 * showing up as a phantom switch. Bad JSON means nothing is hidden, which is the
 * safe way round — a corrupted setting should not be able to hide the menu.
 */
export function readHidden(raw) {
  return readKeyList(raw, isHideable);
}

// A stored JSON list of keys, keeping the strings `keep` accepts. Bad JSON or
// anything but an array reads as empty.
function readKeyList(raw, keep) {
  let parsed;
  try {
    parsed = JSON.parse(raw || '[]');
  } catch {
    return new Set();
  }
  if (!Array.isArray(parsed)) return new Set();
  return new Set(parsed.filter((k) => typeof k === 'string' && keep(k)));
}

/**
 * Clean a list submitted by the panel, ready to store. Same filter as reading,
 * so an unknown key cannot be smuggled in — and, more to the point, neither can
 * `users` or `menu`, which are not features and would be stored as a hide that
 * nothing enforces while the UI acted as though it had worked.
 */
export function sanitiseHidden(list) {
  const seen = new Set();
  for (const key of Array.isArray(list) ? list : []) {
    if (typeof key === 'string' && isHideable(key)) seen.add(key);
  }
  // Sorted so the stored value is stable — the same set of switches always
  // writes the same row, which keeps a diff of the database meaningful.
  return [...seen].sort();
}

/**
 * A path as Express matches it. Express routes ignore case and accept a
 * trailing slash, so `/api/Reviews/` reaches the `/api/reviews` handler — and
 * the patterns above, which are lowercase and anchored, would otherwise miss it
 * and wave a request straight past both gates. Measured: a plain account with
 * no grants read every review's share token through `/api/Reviews`.
 */
const asRouted = (path) => String(path || '').toLowerCase().replace(/\/+$/, '');

/** The feature a path belongs to, or null if it belongs to none of them. */
export function featureForPath(path) {
  const routed = asRouted(path);
  for (const [key, patterns] of Object.entries(FEATURES)) {
    if (patterns.some((re) => re.test(routed))) return key;
  }
  return null;
}

/**
 * The feature blocking this path, or null to let it through. `hidden` is the Set
 * from readHidden(). A path no feature claims is never blocked — the dashboard's
 * own endpoints are not part of this at all.
 */
export function blockedFeature(path, hidden) {
  const key = featureForPath(path);
  return key && hidden.has(key) ? key : null;
}
