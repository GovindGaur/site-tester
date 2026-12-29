// Persistence for the multi-site backoffice: the list of sites you monitor and
// the history of every run against them.
//
// Uses Node's built-in `node:sqlite` — no native module to compile, no server to
// run. Everything lives in a single data.db file next to the app, so it can be
// backed up or deleted by hand.
import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import path from 'path';
import { fileURLToPath } from 'url';
// The one thing this module knows about issue *meaning* rather than storage.
// lib/issues.js owns the key format, so the test for "this key is an empty src"
// lives there and is imported rather than spelled out again here.
import { isEmptySrcKey, isRetiredMobileKey } from './issues.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DB_FILE = process.env.DB_FILE || path.join(__dirname, '..', 'data.db');

// Full result payloads (which embed page screenshots) are kept only for the most
// recent few runs per site. Summary rows are kept forever, so history and
// last-run status survive while the database stays a sane size.
const KEEP_RESULT_BLOBS = 5;

let db = null;

export function openDb(file = DB_FILE) {
  if (db) return db;
  db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(`
    CREATE TABLE IF NOT EXISTS sites (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      name           TEXT    NOT NULL,
      url            TEXT    NOT NULL,
      max_pages      INTEGER NOT NULL DEFAULT 30,
      check_external INTEGER NOT NULL DEFAULT 0,
      single_page    INTEGER NOT NULL DEFAULT 0,
      schedule       TEXT    NOT NULL DEFAULT 'off',
      schedule_hour  INTEGER NOT NULL DEFAULT 3,
      schedule_dow   INTEGER NOT NULL DEFAULT 1,
      enabled        INTEGER NOT NULL DEFAULT 1,
      created_at     TEXT    NOT NULL
    );

    CREATE TABLE IF NOT EXISTS runs (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      site_id         INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      trigger         TEXT    NOT NULL,
      status          TEXT    NOT NULL,
      started_at      TEXT    NOT NULL,
      finished_at     TEXT,
      overall         TEXT,
      pages_checked   INTEGER,
      failed_pages    INTEGER,
      slow_pages      INTEGER,
      avg_load_ms     INTEGER,
      broken_images   INTEGER,
      js_errors       INTEGER,
      external_broken INTEGER,
      func_pass       INTEGER,
      func_fail       INTEGER,
      func_skip       INTEGER,
      issue_count     INTEGER,
      error           TEXT,
      results_gz      BLOB
    );

    CREATE INDEX IF NOT EXISTS idx_runs_site ON runs(site_id, started_at DESC);

    -- The email column is the credential: it is what people sign in with and
    -- where a reset link is sent, so it is required and unique. The username
    -- stays, but only as the display name shown in the sidebar and joined into
    -- the "triggered by" / "created by" columns — it is no longer a way in.
    --
    -- An existing database predates this and has a nullable email; the rebuild
    -- in the migrations below is what brings it up to this shape.
    CREATE TABLE IF NOT EXISTS users (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      username      TEXT    NOT NULL UNIQUE COLLATE NOCASE,
      email         TEXT    NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT    NOT NULL,
      is_active     INTEGER NOT NULL DEFAULT 1,
      created_at    TEXT    NOT NULL,
      last_login_at TEXT
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id         TEXT    PRIMARY KEY,
      user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT    NOT NULL,
      expires_at TEXT    NOT NULL,
      ip         TEXT,
      user_agent TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

    -- "I forgot my password": one row per emailed reset link.
    --
    -- Only the SHA-256 of the token is stored. The raw value exists in the email
    -- and nowhere else, so a copy of this database does not hand anybody a
    -- working link — the same reasoning as password_hash two tables up.
    CREATE TABLE IF NOT EXISTS password_reset_tokens (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT    NOT NULL UNIQUE,
      created_at TEXT    NOT NULL,
      expires_at TEXT    NOT NULL,
      used_at    TEXT,
      ip         TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_password_reset_tokens_user ON password_reset_tokens(user_id);

    -- One row per atomic issue found in a run. This is what makes it possible to
    -- say which issues a new version fixed and which it introduced.
    CREATE TABLE IF NOT EXISTS run_issues (
      run_id  INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
      key     TEXT    NOT NULL,
      type    TEXT    NOT NULL,
      url     TEXT,
      detail  TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_run_issues_run ON run_issues(run_id);

    -- SEO checks that have been filed as ClickUp tasks, so the button knows not
    -- to file them twice.
    --
    -- Keyed on the site and the rule rather than the run: "45 pages have no meta
    -- description" is the same piece of work whether it was noticed in v0.3 or
    -- v0.9, and keying on the run would file it again after every crawl — which
    -- is the exact behaviour that makes people mute an integration. The run it
    -- was filed from is recorded as history, not as identity.
    --
    -- No foreign key to a ClickUp id we do not own: a task deleted over there
    -- leaves a row here, and clickupTaskFor() hands back a link that 404s. That
    -- is better than the alternative, which is silently filing a second copy of
    -- something a person deliberately threw away.
    CREATE TABLE IF NOT EXISTS clickup_tasks (
      site_id    INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      rule_id    TEXT    NOT NULL,
      task_id    TEXT    NOT NULL,
      task_url   TEXT,
      run_id     INTEGER REFERENCES runs(id) ON DELETE SET NULL,
      created_at TEXT    NOT NULL,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      PRIMARY KEY (site_id, rule_id)
    );

    -- Your own test cases, on top of the built-in suite. Two kinds:
    --   'auto'   — a rule the crawler evaluates on every run
    --   'manual' — a checklist item a person marks off after a run
    -- site_id NULL means the row is a library template rather than a live test:
    -- templates are never run, they are copied onto sites.
    CREATE TABLE IF NOT EXISTS test_cases (
      id                  INTEGER PRIMARY KEY AUTOINCREMENT,
      site_id             INTEGER REFERENCES sites(id) ON DELETE CASCADE,
      kind                TEXT    NOT NULL,
      title               TEXT    NOT NULL,
      steps               TEXT,
      expected            TEXT,
      rule_type           TEXT,
      rule_target         TEXT,
      rule_url            TEXT,
      rule_mode           TEXT,
      rule_value          TEXT,
      rule_case_sensitive INTEGER NOT NULL DEFAULT 0,
      enabled             INTEGER NOT NULL DEFAULT 1,
      created_at          TEXT    NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_test_cases_site ON test_cases(site_id);

    -- A person's verdict on a manual test case for one version of a site.
    CREATE TABLE IF NOT EXISTS manual_results (
      run_id       INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
      test_case_id INTEGER NOT NULL REFERENCES test_cases(id) ON DELETE CASCADE,
      status       TEXT    NOT NULL,
      note         TEXT,
      user_id      INTEGER,
      updated_at   TEXT    NOT NULL,
      PRIMARY KEY (run_id, test_case_id)
    );

    -- A shareable review: one page put in front of clients and colleagues so
    -- they can pin comments straight onto it, without an account here.
    --
    -- The token in the URL is the entire credential, and it is stored in
    -- plaintext — the whole point is to hand the link out, which
    -- means the app has to be able to show it again. It is 24 random bytes,
    -- revocable, and scoped to one review, so what a leaked row gives away is
    -- comments on one page rather than access to the app.
    --
    -- capture_mode records how the page is presented: 'iframe' for a site
    -- that allows framing (reviewed live) or 'shot' for one that doesn't
    -- (reviewed as a stored full-page PNG). See lib/screenshot.js.
    CREATE TABLE IF NOT EXISTS reviews (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      site_id      INTEGER REFERENCES sites(id) ON DELETE CASCADE,
      run_id       INTEGER REFERENCES runs(id) ON DELETE SET NULL,
      token        TEXT    NOT NULL UNIQUE,
      title        TEXT    NOT NULL,
      url          TEXT    NOT NULL,
      status       TEXT    NOT NULL DEFAULT 'open',
      deadline     TEXT,
      capture_mode TEXT    NOT NULL DEFAULT 'iframe',
      frame_reason TEXT,
      page_height  INTEGER,
      viewport_w   INTEGER NOT NULL DEFAULT 1440,
      shot         BLOB,
      captured_at  TEXT,
      created_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at   TEXT    NOT NULL,
      revoked      INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_reviews_token ON reviews(token);
    CREATE INDEX IF NOT EXISTS idx_reviews_site ON reviews(site_id, created_at DESC);

    -- One pinned comment, or a reply to one (parent_id set). Pins are stored in
    -- page-document space — x_pct across the width, y_px down from the top
    -- — so they stay put when the review is opened at a different window size.
    -- viewport_w is the width the pin was placed at, which is what lets the
    -- UI say "placed on a phone" rather than silently misplacing it.
    CREATE TABLE IF NOT EXISTS review_comments (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      review_id   INTEGER NOT NULL REFERENCES reviews(id) ON DELETE CASCADE,
      parent_id   INTEGER REFERENCES review_comments(id) ON DELETE CASCADE,
      author_name TEXT    NOT NULL,
      -- How to reach whoever left it. Asked for and required at the boundary
      -- (lib/reviews.js), but nullable here, and deliberately so: comments
      -- written before it was asked for have no address, and a NOT NULL on an
      -- existing table would mean rebuilding it to invent values nobody gave.
      -- So every reader needs a fallback for null.
      author_email TEXT,
      author_user INTEGER REFERENCES users(id) ON DELETE SET NULL,
      body        TEXT    NOT NULL,
      x_pct       REAL,
      y_px        INTEGER,
      viewport_w  INTEGER,
      device      TEXT,
      label       TEXT,
      -- One of lib/reviews.js COMMENT_STATUSES. Rows from when there were only
      -- two of them hold 'open', which normaliseCommentStatus reads as
      -- 'active' — the same state under its old name.
      status      TEXT    NOT NULL DEFAULT 'active',
      -- The backoffice username dealing with it, or NULL for nobody. A name
      -- rather than a user id, like resolved_by beside it: this is a record of
      -- who was asked, and it should survive the account being removed.
      assignee    TEXT,
      resolved_by TEXT,
      resolved_at TEXT,
      -- What the reviewer was using. Kept raw here and summarised on the way
      -- out (lib/reviews.js describeEnv) — the header is the evidence, the
      -- summary is what gets shown, and only the summary leaves the server.
      user_agent  TEXT,
      screen_w    INTEGER,
      screen_h    INTEGER,
      created_at  TEXT    NOT NULL,
      ip          TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_review_comments_review
      ON review_comments(review_id, created_at);

    -- Images a reviewer attached to a comment. "The hero image is wrong" plus a
    -- screenshot of what they mean is feedback somebody can act on without
    -- writing back to ask.
    --
    -- The bytes are the ones this app wrote, never the ones that were uploaded
    -- — see lib/attachments.js for why that is the whole safety story. Stored
    -- here rather than on disk for the same reason captures are: one data.db
    -- file is the backup, and a row that cascades away with its comment cannot
    -- leave an orphan nobody ever cleans up.
    --
    -- No review_id column, deliberately. It would be a second copy of a fact
    -- the comment already holds, and two copies can disagree — the serving
    -- route joins through review_comments so a file is reachable only from the
    -- review its comment belongs to.
    CREATE TABLE IF NOT EXISTS review_comment_files (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      comment_id INTEGER NOT NULL REFERENCES review_comments(id) ON DELETE CASCADE,
      mime       TEXT    NOT NULL,
      bytes      BLOB    NOT NULL,
      width      INTEGER NOT NULL,
      height     INTEGER NOT NULL,
      name       TEXT    NOT NULL,
      created_at TEXT    NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_review_comment_files_comment
      ON review_comment_files(comment_id);

    -- Who a comment mentioned with an @name.
    --
    -- (No backticks anywhere in this file's schema comments: the whole CREATE
    -- block is one template literal, so one of them ends it and the file stops
    -- parsing — taking every test with it.)
    --
    -- Rows rather than a re-read of the body, because a name is not an
    -- identity: two reviewers can be called the same thing, and "@Saurav
    -- Pareek" in a sentence cannot say which of them is meant. That only
    -- matters because a mention sends mail — getting it wrong writes to the
    -- wrong person about somebody else's page.
    --
    -- The name and address are copied in rather than referenced. A reviewer is
    -- not a row anywhere to point at — they are whoever left a comment — and a
    -- mention is a record of what was meant at the time, so it should survive
    -- the account being renamed or removed. person_id is the digest published
    -- to the page (see mentionablePeople), kept so the two ends agree.
    CREATE TABLE IF NOT EXISTS review_comment_mentions (
      comment_id  INTEGER NOT NULL REFERENCES review_comments(id) ON DELETE CASCADE,
      person_id   TEXT    NOT NULL,
      kind        TEXT    NOT NULL,
      name        TEXT    NOT NULL,
      email       TEXT,
      -- When the mail went out, or NULL for "not sent" — no mail server, no
      -- address on record, or it failed. Kept so a comment can say whether
      -- anybody was actually told.
      notified_at TEXT,
      PRIMARY KEY (comment_id, person_id)
    );
    CREATE INDEX IF NOT EXISTS idx_review_comment_mentions_comment
      ON review_comment_mentions(comment_id);

    -- One capture of a review's page per device width. A review is not a single
    -- picture: a reviewer wants to see the phone layout as well as the desktop
    -- one, and on a site that blocks framing the only way to show either is to
    -- have captured it.
    --
    -- Captured on demand and then kept, so the work is bounded by the number of
    -- widths rather than by how often anyone switches: the device list is fixed
    -- at three, so a review can only ever cause three captures.
    --
    -- The matching columns on the reviews table are a denormalised copy of whichever
    -- capture is the review's own width, kept only so the backoffice list stays
    -- one query. This table is the source of truth.
    CREATE TABLE IF NOT EXISTS review_captures (
      review_id    INTEGER NOT NULL REFERENCES reviews(id) ON DELETE CASCADE,
      device       TEXT    NOT NULL,
      path         TEXT    NOT NULL DEFAULT '/',
      width        INTEGER NOT NULL,
      mode         TEXT    NOT NULL,
      frame_reason TEXT,
      page_height  INTEGER,
      shot         BLOB,
      captured_at  TEXT    NOT NULL,
      PRIMARY KEY (review_id, device, path)
    );

    -- The vocabulary reviewers tag comments with. site_id NULL means the label
    -- is offered on every review; a site_id scopes it to one site.
    CREATE TABLE IF NOT EXISTS review_labels (
      id      INTEGER PRIMARY KEY AUTOINCREMENT,
      site_id INTEGER REFERENCES sites(id) ON DELETE CASCADE,
      name    TEXT    NOT NULL,
      colour  TEXT    NOT NULL DEFAULT '#bfa660'
    );

    -- One code that has been emailed to a reviewer and not yet spent. See
    -- lib/reviewers.js for why proving the address beats guessing at it.
    --
    -- Not tied to a review. The question it settles is "does this person read
    -- this mailbox?", which is not a fact about the page they were sent, and
    -- making it one would mean a code per link for a client who gets four.
    --
    -- The attempt count is on the row rather than counted in memory because it
    -- is the cap that makes a six-digit code safe, and a restart must not hand
    -- an attacker five fresh guesses.
    CREATE TABLE IF NOT EXISTS reviewer_codes (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      email      TEXT    NOT NULL,
      code_hash  TEXT    NOT NULL,
      created_at TEXT    NOT NULL,
      expires_at TEXT    NOT NULL,
      attempts   INTEGER NOT NULL DEFAULT 0,
      used_at    TEXT,
      ip         TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_reviewer_codes_email ON reviewer_codes(email);

    -- A browser that has proved it reads an address. Only the SHA-256 of the
    -- token is stored: it is minted once, handed to one browser and never
    -- displayed again, so nothing needs the replayable value — the same
    -- reasoning as password_reset_tokens, and deliberately unlike the review
    -- token, which has to be shown again to be shared.
    CREATE TABLE IF NOT EXISTS reviewer_sessions (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      token_hash   TEXT    NOT NULL UNIQUE,
      email        TEXT    NOT NULL,
      created_at   TEXT    NOT NULL,
      expires_at   TEXT    NOT NULL,
      last_used_at TEXT,
      ip           TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_reviewer_sessions_email ON reviewer_sessions(email);
  `);

  // Columns added after the first release — applied defensively so an existing
  // data.db keeps working without a manual migration step.
  // Coverage mode replaced the single_page boolean. Existing rows are migrated
  // below so a site saved before this column existed keeps behaving the same.
  addColumn('sites', 'mode', 'TEXT');
  db.prepare(
    `UPDATE sites SET mode = CASE WHEN single_page = 1 THEN 'single' ELSE 'full' END
      WHERE mode IS NULL`
  ).run();
  // Single-page is no longer a coverage setting a site can hold — it stays an
  // engine mode, because Manual QA (/compare) runs on it, but was taken out of
  // the site options. A site left on it would render a Mode control with no
  // matching entry, so it is moved to the nearest thing that still exists.
  // The migration above can still produce one from a pre-`mode` database, so
  // this has to run after it rather than instead of it.
  db.prepare(`UPDATE sites SET mode = 'full', single_page = 0 WHERE mode = 'single'`).run();

  // Roles arrived with password-reset requests: somebody has to be allowed to
  // act on them. Existing databases have no role column, so backfill everyone as
  // a plain user and promote the oldest account — the one first-run setup
  // created — to super admin.
  addColumn('users', 'role', 'TEXT');
  db.prepare(`UPDATE users SET role = 'user' WHERE role IS NULL OR role = ''`).run();
  db.prepare(
    `UPDATE users SET role = 'superadmin'
      WHERE id = (SELECT id FROM users ORDER BY id LIMIT 1)
        AND NOT EXISTS (SELECT 1 FROM users WHERE role = 'superadmin')`
  ).run();

  // Which areas a plain account has been given, one per person, as a JSON array
  // of the feature keys in lib/features.js. Deliberately left NULL on existing
  // rows rather than backfilled with anything: no grants is the default state,
  // not a missing value, and it reads as "the dashboard and nothing else" —
  // which is exactly what every account could reach before this column existed.
  // A super admin's column is never consulted; see permissionsFor().
  addColumn('users', 'permissions', 'TEXT');

  // Email started life as an optional contact field that nothing was ever sent
  // to. It is now the credential: people sign in with it, and a reset link is
  // emailed to it. So the column has to become NOT NULL UNIQUE — which SQLite
  // cannot do in place, hence the table rebuild in migrateEmailToRequired().
  addColumn('users', 'email', 'TEXT');
  migrateEmailToRequired();

  // The reset-request queue this replaced: somebody asked, a super admin set a
  // new password by hand and passed it on. People reset their own passwords by
  // email now, so the table is dropped rather than left to rot. Its rows were a
  // record of who asked for what, not of any state the app still reads.
  db.exec('DROP TABLE IF EXISTS password_resets');

  // Simple key/value app settings (Google share list, and whatever comes next).
  db.exec(`CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)`);

  // A spreadsheet you already own that this site's versions get appended to.
  // Needed because a service account has no Drive storage and so cannot create
  // a spreadsheet of its own — but it can happily write into yours.
  addColumn('sites', 'gsheet_id', 'TEXT');

  // The label a review's page is proxied under — see lib/siteproxy.js. Its own
  // key rather than the share token because it lives in a *hostname*, which
  // only allows letters, digits and hyphens.
  addColumn('reviews', 'proxy_key', 'TEXT');
  for (const row of db.prepare('SELECT id FROM reviews WHERE proxy_key IS NULL').all()) {
    db.prepare('UPDATE reviews SET proxy_key = ? WHERE id = ?').run(newProxyKeyForMigration(), row.id);
  }
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_reviews_proxy_key ON reviews(proxy_key)');

  // Which page of the site a comment was left on. A review is a whole site now:
  // the reviewer browses it, switches to commenting wherever they got to, and
  // the note belongs to that page. Existing rows were all left on the page the
  // review opens on, which is what the default records.
  addColumn('review_comments', 'path', 'TEXT');

  // The reviewer's email address, collected alongside their name from now on.
  // Existing rows keep null — nobody was asked, and guessing one would be worse
  // than the gap. See the column comment in the CREATE above.
  addColumn('review_comments', 'author_email', 'TEXT');

  // When the address on the comment was proved, or null for "it wasn't". Null
  // on every row written before this existed, and on every row written while the
  // switch in lib/reviewers.js is off — which is the point of storing it rather
  // than inferring it from the setting. The setting says what is required *now*;
  // this says what was actually true when the comment was left, and those two
  // answers diverge the moment anybody changes the switch.
  addColumn('review_comments', 'author_verified_at', 'TEXT');

  // Who a comment was handed to, and what the reviewer was looking at when
  // they left it. Added rather than backfilled: there is no honest value for
  // either on a comment written before they were asked for, and every reader
  // already copes with null — an unassigned comment and one from before
  // assigning existed look the same, which is correct.
  //
  // The status column is not touched here. 'open' rows keep the word they were
  // written with and are read as 'active' on the way out — see
  // normaliseCommentStatus in lib/reviews.js, and the note on the column.
  addColumn('review_comments', 'assignee', 'TEXT');
  addColumn('review_comments', 'user_agent', 'TEXT');
  addColumn('review_comments', 'screen_w', 'INTEGER');
  addColumn('review_comments', 'screen_h', 'INTEGER');

  // The same widening for captures, which needs the primary key to change —
  // (review_id, device) allows one row per width for the whole review, so a
  // second page could not be stored at all. SQLite cannot alter a primary key,
  // so the table is rebuilt. Detected by the column being absent rather than by
  // a version number, which makes it a no-op on a database that already has it.
  if (!hasColumn('review_captures', 'path')) {
    db.exec(`
      BEGIN;
      CREATE TABLE review_captures_rebuilt (
        review_id    INTEGER NOT NULL REFERENCES reviews(id) ON DELETE CASCADE,
        device       TEXT    NOT NULL,
        path         TEXT    NOT NULL DEFAULT '/',
        width        INTEGER NOT NULL,
        mode         TEXT    NOT NULL,
        frame_reason TEXT,
        page_height  INTEGER,
        shot         BLOB,
        captured_at  TEXT    NOT NULL,
        PRIMARY KEY (review_id, device, path)
      );
      INSERT INTO review_captures_rebuilt
        (review_id, device, path, width, mode, frame_reason, page_height, shot, captured_at)
        SELECT review_id, device, '/', width, mode, frame_reason, page_height, shot, captured_at
          FROM review_captures;
      DROP TABLE review_captures;
      ALTER TABLE review_captures_rebuilt RENAME TO review_captures;
      COMMIT;
    `);
  }

  // Both backfills name the page each review actually opens on, which is only
  // `/` when the review is of a home page. A review of a product page would
  // otherwise have its existing capture and comments labelled as the home page,
  // and re-capturing would then shoot the wrong page.
  for (const r of db.prepare('SELECT id, url FROM reviews').all()) {
    const entry = entryPathForMigration(r.url);
    if (entry === '/') continue;
    db.prepare(`UPDATE review_captures SET path = ? WHERE review_id = ? AND path = '/'`).run(entry, r.id);
    db.prepare(`UPDATE review_comments SET path = ? WHERE review_id = ? AND path IS NULL AND parent_id IS NULL`)
      .run(entry, r.id);
  }
  db.prepare(`UPDATE review_comments SET path = '/' WHERE path IS NULL AND parent_id IS NULL`).run();

  addColumn('runs', 'gsheet_url', 'TEXT');
  addColumn('runs', 'version', 'TEXT');
  addColumn('runs', 'bump', 'TEXT');
  addColumn('runs', 'triggered_by', 'INTEGER');
  addColumn('runs', 'new_issues', 'INTEGER');
  addColumn('runs', 'fixed_issues', 'INTEGER');
  addColumn('runs', 'ongoing_issues', 'INTEGER');

  // Versions used to be semver — 1.0.0, 1.0.1 … 1.0.11 — where the third
  // component only ever counted runs, because nothing is released against these
  // numbers. They are two-part numbers now, counting in tenths (0.1 … 0.9, 1.0,
  // 1.1), so renumber the history rather than leave a site's run list changing
  // format half way down.
  //
  // Only the label is rewritten: issue counts and run-to-run diffs are keyed on
  // the run, not on its number. Two runs that shared a version keep sharing one
  // — that happens when a run errors and the next bumps from the same completed
  // baseline, and splitting them now would invent history that never happened.
  // Detected by shape rather than a schema version, like the rebuild above: once
  // a site has no three-part version left there is nothing here to match.
  const threePart = /^\d+\.\d+\.\d+$/;
  const versioned = db
    .prepare('SELECT id, site_id, version FROM runs WHERE version IS NOT NULL ORDER BY site_id, started_at, id')
    .all();
  const toRenumber = new Set(versioned.filter((r) => threePart.test(r.version)).map((r) => r.site_id));
  if (toRenumber.size) {
    // A whole site at a time, even the rows already in the new shape, so one
    // site's numbering stays a single unbroken sequence.
    const setVersion = db.prepare('UPDATE runs SET version = ? WHERE id = ?');
    const assigned = new Map(); // site id → old version → new version
    for (const r of versioned) {
      if (!toRenumber.has(r.site_id)) continue;
      let forSite = assigned.get(r.site_id);
      if (!forSite) assigned.set(r.site_id, (forSite = new Map()));
      let next = forSite.get(r.version);
      if (!next) {
        const seq = forSite.size + 1; // 1 → 0.1, 9 → 0.9, 10 → 1.0, 20 → 2.0
        next = `${Math.floor(seq / 10)}.${seq % 10}`;
        forSite.set(r.version, next);
      }
      if (next !== r.version) setVersion.run(next, r.id);
    }
  }

  // Which extra check categories a site runs, and how. All default to off so an
  // existing site keeps producing exactly the results it did before.
  addColumn('sites', 'check_a11y', 'INTEGER NOT NULL DEFAULT 0');
  addColumn('sites', 'check_seo', 'INTEGER NOT NULL DEFAULT 0');
  addColumn('sites', 'check_ssl', 'INTEGER NOT NULL DEFAULT 0');
  addColumn('sites', 'check_mobile', 'INTEGER NOT NULL DEFAULT 0');
  // The mobile pass is switched off for everyone (`checks.mobile` in
  // lib/tester.js). The engine ignores the flag, so this only stops a row
  // claiming a check nothing runs — the trap every other setting here avoids,
  // where the dashboard shows one thing and the run does another. The column
  // stays, vestigial like sites.single_page: nothing reads it, and a SQLite
  // column drop is the riskier half of removing it.
  //
  // Has to come after the addColumn above, not with the other data migrations
  // higher up: a database old enough to predate the column reaches those lines
  // before it exists, and this statement would abort startup on it.
  db.prepare(`UPDATE sites SET check_mobile = 0 WHERE check_mobile <> 0`).run();
  // 'off' | 'new' (only when a version introduces something) | 'always'
  addColumn('sites', 'notify', `TEXT NOT NULL DEFAULT 'off'`);

  // The Figma share link a page-mode site's design lives at. Only meaningful in
  // that mode, but stored unconditionally: a link kept through a temporary
  // switch to another mode is a link nobody has to find and paste again.
  //
  // Nothing in a run reads it. It is what fills the Compare view when the site
  // row's button opens /compare — see ComparePage's ?url= / ?figma= prefill.
  addColumn('sites', 'figma_url', 'TEXT');

  // How many crawl pages load at once (lib/tester.js, CRAWL_TABS_DEFAULT).
  // Existing sites take the default and get faster; one whose server cannot
  // take it is set back to 1, which crawls exactly as every run used to.
  addColumn('sites', 'crawl_tabs', 'INTEGER NOT NULL DEFAULT 4');

  // Columns from features that were added and then withdrawn. A database that
  // saw the interim version still carries them, so retire them rather than
  // leaving fields nothing reads:
  //   login_*       — signed-in testing
  //   check_sitemap — crawling from the XML sitemap
  for (const column of ['login_url', 'login_user', 'login_pass_enc', 'check_sitemap']) {
    dropColumn('sites', column);
  }

  // API tokens — bearer credentials for triggering a run from a deploy pipeline
  // — were withdrawn. Dropped rather than left in place: the rows are password
  // hashes for an authentication path that no longer exists, and a credential
  // nothing can spend is only a liability sitting in a backup. Runs that a token
  // once started keep `trigger = 'api'` in their own row, so version history
  // still reads back exactly as it did.
  db.exec('DROP TABLE IF EXISTS api_tokens');

  // Per-run scores for the new categories, so history and trends survive after
  // the full result payload has been pruned.
  addColumn('runs', 'a11y_issues', 'INTEGER');
  addColumn('runs', 'seo_issues', 'INTEGER');
  addColumn('runs', 'lcp_ms', 'INTEGER');
  addColumn('runs', 'cls', 'REAL');
  addColumn('runs', 'ssl_days_left', 'INTEGER');

  // What the run examined, as JSON — see `checks` in lib/tester.js. Its own
  // column rather than left inside results_gz because that payload is pruned
  // after a few runs (KEEP_RESULT_BLOBS) while run_issues rows live forever, so
  // a baseline's blob is routinely gone when its issues are still being diffed
  // against. NULL on every existing row, and read as "everything was examined" —
  // which is what every run before this column actually did, both live modes
  // having run all five checks. See getRunChecks().
  addColumn('runs', 'checks_done', 'TEXT');

  // Reviews created before captures were per-device have their one capture on
  // the reviews row. Move it into the new table so the device switcher has
  // something to show for them, rather than treating an existing review as
  // never captured and re-shooting it behind somebody's back.
  //
  // The width→device mapping is written out here rather than imported from
  // lib/reviews.js: this runs once, against whatever widths were in use when
  // the row was written, and it must not change if that list ever does.
  db.prepare(
    `INSERT INTO review_captures
       (review_id, device, width, mode, frame_reason, page_height, shot, captured_at)
     SELECT id,
            CASE viewport_w WHEN 390 THEN 'phone' WHEN 820 THEN 'tablet' ELSE 'desktop' END,
            viewport_w, capture_mode, frame_reason, page_height, shot, captured_at
       FROM reviews
      WHERE captured_at IS NOT NULL
        AND id NOT IN (SELECT review_id FROM review_captures)`
  ).run();

  // Seed the review label vocabulary once, so a fresh install has something to
  // tag with. Only when the table is completely empty: somebody who deleted the
  // defaults on purpose should not get them back on the next restart.
  if (!db.prepare('SELECT 1 FROM review_labels LIMIT 1').get()) {
    const ins = db.prepare('INSERT INTO review_labels (site_id, name, colour) VALUES (NULL, ?, ?)');
    for (const [name, colour] of DEFAULT_REVIEW_LABELS) ins.run(name, colour);
  }

  // A run left in 'running' state means the server was killed mid-run — there is
  // no process to finish it, so mark it interrupted rather than leaving the
  // dashboard showing a spinner forever.
  db.prepare(
    `UPDATE runs SET status='error', error='Interrupted — server restarted', finished_at=?
     WHERE status='running'`
  ).run(nowIso());

  return db;
}

// A hostname-safe key for the review proxy. Duplicated from lib/siteproxy.js
// rather than imported, so opening the database never depends on the proxy
// module — the migration above has to run before anything else is wired up.
function newProxyKeyForMigration() {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = randomBytes(24);
  let out = '';
  for (const byte of bytes) out += alphabet[byte % alphabet.length];
  return out;
}

// The starter label vocabulary for reviews. Editable afterwards — this is only
// what a fresh database begins with.
const DEFAULT_REVIEW_LABELS = [
  ['Bug', '#b81e38'],
  ['Design', '#3a104a'],
  ['Copy', '#a35a15'],
  ['Content', '#2e7d4f'],
  ['Question', '#6e5c79'],
];

// Duplicated from lib/reviews.js on purpose: opening the database is the one
// thing that must not depend on the rest of the app, and a migration has to
// keep working even if that function later changes shape.
function entryPathForMigration(url) {
  try {
    const u = new URL(url);
    const path = (u.pathname || '/') + (u.search || '');
    return path.startsWith('/') ? path : `/${path}`;
  } catch {
    return '/';
  }
}

function hasColumn(table, column) {
  return db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);
}

// Add a column only if it isn't already there — SQLite has no
// "ADD COLUMN IF NOT EXISTS", so check the table definition first.
function addColumn(table, column, type) {
  if (hasColumn(table, column)) return;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
}

/**
 * Accounts that stand between this database and an email-is-the-credential
 * schema: rows with no address, and addresses two accounts share (ignoring
 * case, which is how the unique index compares them).
 *
 * Exported because startup checks it: an install where somebody has no email is
 * an install where that person can no longer sign in, and finding that out at
 * boot with a list of names beats finding out when they try to log in. See
 * scripts/set-emails.js, which is what fills them in.
 */
export function usersNeedingEmail() {
  const missing = conn()
    .prepare(
      `SELECT id, username, role FROM users
        WHERE email IS NULL OR TRIM(email) = '' ORDER BY id`
    )
    .all();
  const duplicates = conn()
    .prepare(
      `SELECT LOWER(TRIM(email)) AS email, COUNT(*) AS n,
              GROUP_CONCAT(username, ', ') AS usernames
         FROM users
        WHERE email IS NOT NULL AND TRIM(email) <> ''
        GROUP BY LOWER(TRIM(email))
       HAVING n > 1`
    )
    .all();
  return { missing, duplicates };
}

// Whether the rebuild has already happened — i.e. the column is NOT NULL.
function emailIsRequired() {
  const col = db.prepare('PRAGMA table_info(users)').all().find((c) => c.name === 'email');
  return !!col && col.notnull === 1;
}

/**
 * Tighten users.email to NOT NULL UNIQUE by rebuilding the table, which is the
 * only way SQLite will do it.
 *
 * Deliberately a no-op while any account still has no address or two share one:
 * the rebuild would fail on the constraint, and a migration that throws here
 * leaves an install that cannot start and cannot be fixed. Instead the column
 * stays as it was, usersNeedingEmail() reports the rows, startup refuses with
 * that list, and `npm run set-emails` walks through them. The next boot finds
 * every row filled and rebuilds then.
 */
function migrateEmailToRequired() {
  if (emailIsRequired()) return;
  const { missing, duplicates } = usersNeedingEmail();
  if (missing.length || duplicates.length) return;

  // Addresses were stored as typed. The column is about to be the login key, so
  // normalise the whitespace now rather than making every lookup do it.
  db.prepare('UPDATE users SET email = TRIM(email)').run();

  // The 12-step ALTER TABLE dance from the SQLite docs. Foreign keys go off
  // around it so that dropping `users` does not cascade every session away —
  // sessions.user_id still points at the ids being copied across. The PRAGMA
  // cannot move inside a transaction, so it sits either side of one.
  db.exec('PRAGMA foreign_keys = OFF');
  try {
    db.exec(`
      BEGIN;
      CREATE TABLE users_rebuild (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        username      TEXT    NOT NULL UNIQUE COLLATE NOCASE,
        email         TEXT    NOT NULL UNIQUE COLLATE NOCASE,
        password_hash TEXT    NOT NULL,
        is_active     INTEGER NOT NULL DEFAULT 1,
        created_at    TEXT    NOT NULL,
        last_login_at TEXT,
        role          TEXT,
        permissions   TEXT
      );
      INSERT INTO users_rebuild
        (id, username, email, password_hash, is_active, created_at, last_login_at, role, permissions)
        SELECT id, username, email, password_hash, is_active, created_at, last_login_at, role, permissions
          FROM users;
      DROP TABLE users;
      ALTER TABLE users_rebuild RENAME TO users;
      COMMIT;
    `);
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Already rolled back by the failing statement — nothing to undo.
    }
    throw err;
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
}

// Drop a column that a previous version added, if it is still there. Used only
// to retire a withdrawn feature's storage — never for anything with live data.
function dropColumn(table, column) {
  if (!hasColumn(table, column)) return;
  try {
    db.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
  } catch {
    // DROP COLUMN needs SQLite 3.35+. On anything older the column simply
    // stays: it is unreferenced, so leaving it costs nothing.
  }
}

function conn() {
  return db || openDb();
}

const nowIso = () => new Date().toISOString();

// Build the SET clause for a partial update: only the keys actually present in
// `patch` are written, so a caller can send a single changed field.
// `fields` maps camelCase input keys to column names; `bools` names the ones
// SQLite must receive as 0/1.
function applyPatch(table, id, patch, fields, bools) {
  const sets = [];
  const vals = [];
  for (const [key, col] of Object.entries(fields)) {
    if (!(key in patch)) continue;
    sets.push(`${col} = ?`);
    vals.push(bools.has(key) ? (patch[key] ? 1 : 0) : patch[key]);
  }
  if (!sets.length) return;
  vals.push(id);
  conn().prepare(`UPDATE ${table} SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
}

/* ---------------- Sites ---------------- */

// Every site with its most recent run flattened onto the row — that single query
// is what the dashboard table renders.
const SITE_WITH_LAST_RUN = `
  SELECT s.*,
         r.id            AS last_run_id,
         r.status        AS last_status,
         r.overall       AS last_overall,
         r.started_at    AS last_started_at,
         r.finished_at   AS last_finished_at,
         r.issue_count   AS last_issue_count,
         r.pages_checked AS last_pages_checked,
         r.failed_pages  AS last_failed_pages,
         r.avg_load_ms   AS last_avg_load_ms,
         r.func_fail     AS last_func_fail,
         r.error         AS last_error,
         r.version       AS last_version,
         r.new_issues    AS last_new_issues,
         r.fixed_issues  AS last_fixed_issues,
         r.a11y_issues   AS last_a11y_issues,
         r.seo_issues    AS last_seo_issues,
         r.lcp_ms        AS last_lcp_ms,
         r.ssl_days_left AS last_ssl_days_left,
         -- A Design Match run that compared nothing against its design: a link to
         -- a single layer, Figma down, no token. Measured on hf4you: such a run
         -- read "ISSUES FOUND · 1" in the table, from a broken external link, and
         -- nothing on the row said the design had never been looked at. See
         -- listRuns for why pageAudit = 0 means Design Match; design is set only
         -- when at least one section was compared (lib/runner.js).
         (json_extract(r.checks_done, '$.pageAudit') = 0
           AND json_extract(r.checks_done, '$.design') IS NOT 1) AS last_design_skipped,
         u.username      AS last_triggered_by
    FROM sites s
    LEFT JOIN runs r ON r.id = (
      SELECT id FROM runs WHERE site_id = s.id ORDER BY started_at DESC, id DESC LIMIT 1
    )
    LEFT JOIN users u ON u.id = r.triggered_by
`;

export function listSites() {
  return conn().prepare(`${SITE_WITH_LAST_RUN} ORDER BY s.name COLLATE NOCASE`).all();
}

export function getSite(id) {
  return conn().prepare(`${SITE_WITH_LAST_RUN} WHERE s.id = ?`).get(id) || null;
}

// Fall back to the hostname when no display name was supplied, so a site added
// through any path (HTTP, a script, a test) always has something to show.
function defaultName(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return String(url || 'site');
  }
}

export function createSite(s) {
  const name = String(s.name || '').trim() || defaultName(s.url);
  const r = conn()
    .prepare(
      `INSERT INTO sites (name, url, max_pages, check_external, single_page, mode,
                          schedule, schedule_hour, schedule_dow, enabled, created_at,
                          check_a11y, check_seo, check_ssl, check_mobile, notify, figma_url,
                          crawl_tabs)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      name,
      String(s.url),
      s.maxPages ?? 30,
      s.checkExternal ? 1 : 0,
      // single_page is kept in sync so anything still reading it stays correct.
      (s.mode || 'full') === 'single' ? 1 : 0,
      s.mode || 'full',
      s.schedule || 'off',
      s.scheduleHour ?? 3,
      s.scheduleDow ?? 1,
      s.enabled === false ? 0 : 1,
      nowIso(),
      s.checkA11y ? 1 : 0,
      s.checkSeo ? 1 : 0,
      s.checkSsl ? 1 : 0,
      s.checkMobile ? 1 : 0,
      s.notify || 'off',
      s.figmaUrl || null,
      s.crawlTabs ?? 4
    );
  return getSite(Number(r.lastInsertRowid));
}

const SITE_FIELDS = {
  name: 'name',
  url: 'url',
  maxPages: 'max_pages',
  checkExternal: 'check_external',
  singlePage: 'single_page',
  mode: 'mode',
  schedule: 'schedule',
  scheduleHour: 'schedule_hour',
  scheduleDow: 'schedule_dow',
  enabled: 'enabled',
  checkA11y: 'check_a11y',
  checkSeo: 'check_seo',
  checkSsl: 'check_ssl',
  checkMobile: 'check_mobile',
  notify: 'notify',
  figmaUrl: 'figma_url',
  crawlTabs: 'crawl_tabs',
};
const SITE_BOOLS = new Set([
  'checkExternal', 'singlePage', 'enabled',
  'checkA11y', 'checkSeo', 'checkSsl', 'checkMobile',
]);

export function updateSite(id, patch) {
  applyPatch('sites', id, patch, SITE_FIELDS, SITE_BOOLS);
  return getSite(id);
}

export function deleteSite(id) {
  return conn().prepare('DELETE FROM sites WHERE id = ?').run(id).changes > 0;
}

/* ---------------- Runs ---------------- */

// The newest *completed* run for a site — the baseline that the next run's
// version is bumped from and whose issues it is compared against.
export function lastCompletedRun(siteId) {
  return (
    conn()
      .prepare(
        `SELECT * FROM runs WHERE site_id = ? AND status = 'done'
          ORDER BY started_at DESC, id DESC LIMIT 1`
      )
      .get(siteId) || null
  );
}

export function startRun(siteId, trigger, { userId = null, version = null, bump = 'patch' } = {}) {
  const r = conn()
    .prepare(
      `INSERT INTO runs (site_id, trigger, status, started_at, triggered_by, version, bump)
       VALUES (?, ?, 'running', ?, ?, ?, ?)`
    )
    .run(siteId, trigger, nowIso(), userId, version, bump);
  return Number(r.lastInsertRowid);
}

// Persist the atomic issue list for a run, so later runs can diff against it.
export function saveRunIssues(runId, issues) {
  const stmt = conn().prepare(
    'INSERT INTO run_issues (run_id, key, type, url, detail) VALUES (?, ?, ?, ?, ?)'
  );
  for (const i of issues) {
    stmt.run(runId, i.key, i.type, i.url || '', (i.detail || '').slice(0, 2000));
  }
}

/**
 * A run's stored issues — minus the ones this build no longer considers issues.
 *
 * The only filtering this function does, and it is deliberately here rather than
 * at the half-dozen call sites: every reader of a stored issue list comes
 * through this door, and one that missed the filter would compare a filtered
 * list against an unfiltered one. That comparison is what reports a finding as
 * *fixed* — so a missed call site would not show a stray row, it would tell
 * somebody their site improved.
 *
 * Two cases so far, both in lib/issues.js: `<img src="">` findings, and
 * everything the mobile pass raised before that check was switched off for
 * everyone. See isEmptySrcKey and isRetiredMobileKey for why each one goes.
 *
 * `<img src="">` was the first. The crawl stopped recording them (see
 * lib/tester.js), but twelve runs' worth are already in the database, and
 * deleting rows from a past version is not on the table: a run is a numbered
 * thing a client's spreadsheet was generated from.
 *
 * The run-level counters (`issue_count` and friends) are untouched by this, so a
 * run crawled before the change can show a total a few higher than the list
 * underneath it. That is the honest way round — those columns record what the
 * crawl found at the time, and rewriting them would edit history to match
 * today's opinion.
 */
export function getRunIssues(runId) {
  return conn()
    .prepare('SELECT key, type, url, detail FROM run_issues WHERE run_id = ?')
    .all(runId)
    .filter((i) => !isEmptySrcKey(i.key) && !isRetiredMobileKey(i.key));
}

/**
 * Every issue of the given type or types across a site's recent completed runs,
 * oldest first, for the per-rule trend lines on the site audit.
 *
 * Several types because the audit tab groups three of them — a single string is
 * still accepted, and is what every other caller passes.
 *
 * Issue rows outlive the result payloads they came from — only the payloads are
 * pruned (see KEEP_RESULT_BLOBS) — so this reaches back over runs whose detail
 * is long gone. The keys come back raw because what identifies a rule lives
 * inside them (`seo|<url>|<rule>`), and splitting that in SQL would put the key
 * format in two places.
 */
export function issueHistory(siteId, type, limit = 10) {
  const types = Array.isArray(type) ? type : [type];
  if (!types.length) return [];
  const runs = conn()
    .prepare(
      `SELECT id, version, started_at FROM runs
        WHERE site_id = ? AND status = 'done'
        ORDER BY started_at DESC, id DESC
        LIMIT ?`
    )
    .all(siteId, limit)
    .reverse();
  if (!runs.length) return [];

  // url and the start of the detail ride along with the key. The grouped tabs
  // for failed pages, JS errors and accessibility name their checks from those
  // (a failed page's kind is only in its detail), and a trend that could not
  // tell one kind from another would read flat for every one of them. 200
  // characters is enough for every pattern that reads a detail, and pulling a
  // JS error's full 500 over ten runs is memory spent on nothing.
  const rows = conn()
    .prepare(
      `SELECT run_id, key, url, substr(detail, 1, 200) AS detail FROM run_issues
        WHERE type IN (${types.map(() => '?').join(',')})
          AND run_id IN (${runs.map(() => '?').join(',')})`
    )
    .all(...types, ...runs.map((r) => r.id));

  const byRun = new Map(runs.map((r) => [r.id, []]));
  for (const row of rows) byRun.get(row.run_id).push(row);
  // `keys` kept beside `rows` for anything that only ever wanted the keys.
  return runs.map((r) => {
    const list = byRun.get(r.id);
    return {
      runId: r.id,
      version: r.version,
      keys: list.map((row) => row.key),
      rows: list.map((row) => ({ key: row.key, url: row.url, detail: row.detail })),
    };
  });
}

export function finishRun(runId, results, issueCount, diff = null) {
  const s = results.summary || {};
  conn()
    .prepare(
      `UPDATE runs SET status='done', finished_at=?, overall=?, pages_checked=?, failed_pages=?,
              slow_pages=?, avg_load_ms=?, broken_images=?, js_errors=?, external_broken=?,
              func_pass=?, func_fail=?, func_skip=?, issue_count=?,
              new_issues=?, fixed_issues=?, ongoing_issues=?,
              a11y_issues=?, seo_issues=?, lcp_ms=?, cls=?, ssl_days_left=?,
              checks_done=?, results_gz=?
       WHERE id = ?`
    )
    .run(
      nowIso(),
      s.overall ?? null,
      s.pagesChecked ?? 0,
      s.failedPages ?? 0,
      s.slowPages ?? 0,
      s.avgLoadMs ?? 0,
      s.brokenImages ?? 0,
      s.jsErrors ?? 0,
      s.externalBroken ?? 0,
      s.funcPass ?? 0,
      s.funcFail ?? 0,
      s.funcSkip ?? 0,
      issueCount ?? 0,
      diff ? diff.added.length : null,
      diff ? diff.fixed.length : null,
      diff ? diff.ongoing.length : null,
      // Null rather than 0 when a category was switched off, so a trend line
      // shows a gap instead of pretending the score was perfect.
      s.a11yIssues ?? null,
      s.seoIssues ?? null,
      s.lcpMs ?? null,
      s.cls ?? null,
      s.sslDaysLeft ?? null,
      results.checks ? JSON.stringify(results.checks) : null,
      gzipSync(Buffer.from(JSON.stringify(results))),
      runId
    );
  pruneResultBlobs(runId);
}

/**
 * What a run examined, or `null` when it did not say.
 *
 * `null` is not "nothing" — it is "unrecorded", and every reader treats it as
 * *everything*, because a run from before this column ran all five checks. The
 * two are worlds apart to diffIssues(): read the wrong way round, a stored run
 * would have its whole issue list declared repaired the next time the site ran.
 *
 * A malformed value is treated the same way. Guessing narrowly from a row we
 * cannot parse is the one outcome worth ruling out.
 */
export function getRunChecks(runId) {
  const row = conn().prepare('SELECT checks_done FROM runs WHERE id = ?').get(runId);
  if (!row || !row.checks_done) return null;
  try {
    const parsed = JSON.parse(row.checks_done);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export function failRun(runId, message) {
  conn()
    .prepare(`UPDATE runs SET status='error', finished_at=?, error=? WHERE id = ?`)
    .run(nowIso(), String(message || 'Unknown error'), runId);
}

// Drop stored result payloads for all but the newest few runs of this run's site.
function pruneResultBlobs(runId) {
  conn()
    .prepare(
      `UPDATE runs SET results_gz = NULL
        WHERE site_id = (SELECT site_id FROM runs WHERE id = ?)
          AND results_gz IS NOT NULL
          AND id NOT IN (
            SELECT id FROM runs
             WHERE site_id = (SELECT site_id FROM runs WHERE id = ?)
               AND results_gz IS NOT NULL
             ORDER BY started_at DESC, id DESC
             LIMIT ?
          )`
    )
    .run(runId, runId, KEEP_RESULT_BLOBS);
}

export function listRuns(siteId, limit = 30) {
  return conn()
    .prepare(
      `SELECT r.id, r.site_id, r.trigger, r.status, r.started_at, r.finished_at, r.overall,
              r.pages_checked, r.failed_pages, r.slow_pages, r.avg_load_ms, r.broken_images,
              r.js_errors, r.external_broken, r.func_pass, r.func_fail, r.func_skip,
              r.issue_count, r.error, r.version, r.bump,
              r.new_issues, r.fixed_issues, r.ongoing_issues,
              r.a11y_issues, r.seo_issues, r.lcp_ms, r.cls, r.ssl_days_left,
              u.username AS triggered_by, r.gsheet_url,
              (r.results_gz IS NOT NULL) AS has_results,
              -- Was this a Design Match run? Asked of the RUN, not of the site:
              -- the runs table has no mode column, and a site switched modes
              -- since would otherwise show the document button on old crawl runs
              -- and hide it on the very runs that have a comparison. pageAudit is
              -- false for exactly and only page mode, see checks in lib/tester.js.
              -- (No backticks in here: this SQL is inside a template literal.)
              (json_extract(r.checks_done, '$.pageAudit') = 0) AS is_design_match,
              -- And one that compared nothing against its design. See SITE_WITH_LAST_RUN.
              (json_extract(r.checks_done, '$.pageAudit') = 0
                AND json_extract(r.checks_done, '$.design') IS NOT 1) AS design_skipped,
              (SELECT COUNT(*) FROM manual_results m WHERE m.run_id = r.id AND m.status='pass') AS manual_pass,
              (SELECT COUNT(*) FROM manual_results m WHERE m.run_id = r.id AND m.status='fail') AS manual_fail,
              (SELECT COUNT(*) FROM manual_results m WHERE m.run_id = r.id AND m.status='skip') AS manual_skip
         FROM runs r
         LEFT JOIN users u ON u.id = r.triggered_by
        WHERE r.site_id = ? ORDER BY r.started_at DESC, r.id DESC LIMIT ?`
    )
    .all(siteId, limit);
}

export function getRun(runId) {
  return conn().prepare('SELECT * FROM runs WHERE id = ?').get(runId) || null;
}

// Oldest-first series for the trend charts. Summary rows are kept for ever
// (only the result payloads are pruned), so this reaches back over the site's
// whole history without needing any new bookkeeping.
export function runTrend(siteId, limit = 30) {
  const rows = conn()
    .prepare(
      `SELECT id, version, started_at, overall, issue_count, avg_load_ms, failed_pages,
              slow_pages, broken_images, js_errors, external_broken, func_fail,
              new_issues, fixed_issues, a11y_issues, seo_issues, lcp_ms, cls, ssl_days_left
         FROM runs
        WHERE site_id = ? AND status = 'done'
        ORDER BY started_at DESC, id DESC
        LIMIT ?`
    )
    .all(siteId, limit);
  return rows.reverse();
}

// The full results object for a run, or null if its payload has been pruned.
export function getRunResults(runId) {
  const row = conn().prepare('SELECT results_gz FROM runs WHERE id = ?').get(runId);
  if (!row || !row.results_gz) return null;
  try {
    return JSON.parse(gunzipSync(Buffer.from(row.results_gz)).toString());
  } catch {
    return null;
  }
}

/* ---------------- Users ---------------- */

const USER_COLS =
  'id, username, email, role, is_active, created_at, last_login_at, permissions';

export const SUPERADMIN = 'superadmin';

export function countUsers() {
  return conn().prepare('SELECT COUNT(*) AS n FROM users').get().n;
}

// `email` is required — it is what this account will sign in with. Callers put
// it through readEmail() in server.js first, which validates the shape and
// rejects one already in use.
export function createUser({
  username,
  passwordHash,
  role = 'user',
  permissions = null,
  email,
}) {
  const r = conn()
    .prepare(
      `INSERT INTO users (username, password_hash, role, created_at, permissions, email)
         VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(
      username,
      passwordHash,
      role === SUPERADMIN ? SUPERADMIN : 'user',
      nowIso(),
      // Stored as given — the caller has already put it through
      // sanitisePermissions(). Null rather than '[]' for an account with no
      // grants, so a row that was never given any is indistinguishable from one
      // created before the column existed; both read the same way.
      permissions && permissions.length ? JSON.stringify(permissions) : null,
      String(email).trim()
    );
  return getUser(Number(r.lastInsertRowid));
}

export function getUser(id) {
  return conn().prepare(`SELECT ${USER_COLS} FROM users WHERE id = ?`).get(id) || null;
}

// Includes the hash — only for the login path. Matched on email because that is
// what people sign in with; COLLATE NOCASE on the column makes the comparison
// case-insensitive, so nobody is locked out by a capital letter in their own
// address.
export function getUserByEmailForLogin(email) {
  return conn().prepare('SELECT * FROM users WHERE email = ?').get(String(email).trim()) || null;
}

// Includes the hash, for the two places that need to check a password against an
// already-identified account: changing your own, and spending a reset token.
export function getUserWithHash(id) {
  return conn().prepare('SELECT * FROM users WHERE id = ?').get(id) || null;
}

// Only for the "that name is taken" check when creating an account. Usernames
// are still unique and still displayed everywhere; they are just not a way in.
export function getUserByUsername(username) {
  return conn().prepare(`SELECT ${USER_COLS} FROM users WHERE username = ?`).get(String(username)) || null;
}

export function listUsers() {
  return conn().prepare(`SELECT ${USER_COLS} FROM users ORDER BY username COLLATE NOCASE`).all();
}

export function setUserPassword(id, passwordHash) {
  return conn().prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(passwordHash, id).changes > 0;
}

export function setUserActive(id, active) {
  return conn().prepare('UPDATE users SET is_active = ? WHERE id = ?').run(active ? 1 : 0, id).changes > 0;
}

export function setUserRole(id, role) {
  return conn()
    .prepare('UPDATE users SET role = ? WHERE id = ?')
    .run(role === SUPERADMIN ? SUPERADMIN : 'user', id).changes > 0;
}

// Replaces the whole list rather than adding to it: the picker in the Users
// panel hands back everything that is ticked, so a key missing from it is a
// grant that was taken away, not one left unmentioned.
//
// Promoting somebody to super admin does not clear this, and demoting them does
// not rebuild it — the column is simply not consulted while they hold the role
// (see permissionsFor()), so a demotion returns them to the grants they had.
export function setUserPermissions(id, permissions) {
  return conn()
    .prepare('UPDATE users SET permissions = ? WHERE id = ?')
    .run(permissions && permissions.length ? JSON.stringify(permissions) : null, id).changes > 0;
}

// Changing an address changes what this person signs in with. It can never be
// blanked — an account with no email could not log in and could not be
// recovered — so callers must pass a validated one.
export function setUserEmail(id, email) {
  return conn()
    .prepare('UPDATE users SET email = ? WHERE id = ?')
    .run(String(email).trim(), id).changes > 0;
}

/**
 * Whoever already holds this address, ignoring case and ignoring one id — the
 * account being edited, which is allowed to keep its own.
 */
export function userByEmail(email, exceptId = null) {
  return (
    conn()
      .prepare(
        `SELECT ${USER_COLS} FROM users
          WHERE email = ? AND (? IS NULL OR id <> ?)`
      )
      .get(String(email).trim(), exceptId, exceptId) || null
  );
}

// Counts only accounts that can actually sign in — a disabled super admin is
// nobody's way back into user management.
export function countActiveSuperAdmins() {
  return conn()
    .prepare(`SELECT COUNT(*) AS n FROM users WHERE role = ? AND is_active = 1`)
    .get(SUPERADMIN).n;
}

export function touchLogin(id) {
  conn().prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(nowIso(), id);
}

export function deleteUser(id) {
  return conn().prepare('DELETE FROM users WHERE id = ?').run(id).changes > 0;
}

/* ---------------- Sessions ---------------- */

export function createSession({ id, userId, expiresAt, ip, userAgent }) {
  conn()
    .prepare('INSERT INTO sessions (id, user_id, created_at, expires_at, ip, user_agent) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, userId, nowIso(), expiresAt, ip || '', String(userAgent || '').slice(0, 300));
}

// Resolves a session id to its user, rejecting expired sessions and users that
// have since been deactivated or deleted.
export function getSessionUser(sid, now = new Date()) {
  const row = conn()
    .prepare(
      `SELECT s.id AS sid, s.expires_at, u.id, u.username, u.email, u.role, u.is_active,
              u.permissions
         FROM sessions s JOIN users u ON u.id = s.user_id
        WHERE s.id = ?`
    )
    .get(sid);
  if (!row) return null;
  if (new Date(row.expires_at).getTime() <= now.getTime()) {
    deleteSession(sid);
    return null;
  }
  if (!row.is_active) return null;
  // `permissions` comes along with the session on purpose: the API checks it on
  // every request that touches a grantable area, and joining it here costs
  // nothing while a second query per request would not. Still the raw column —
  // features.js permissionsFor() is what turns it into an answer, so a role
  // change takes effect on the next request rather than the next sign-in.
  return {
    id: row.id,
    username: row.username,
    // Along for the ride so a staff reply in a review thread is attributed the
    // same way a guest's is — the address is required on a comment, and asking
    // somebody who is signed in to type theirs would be asking for what the
    // account already knows. Never sent to the browser: req.user is read
    // field by field, never serialised whole.
    email: row.email || null,
    role: row.role || 'user',
    permissions: row.permissions,
    expiresAt: row.expires_at,
  };
}

export function touchSession(sid, expiresAt) {
  conn().prepare('UPDATE sessions SET expires_at = ? WHERE id = ?').run(expiresAt, sid);
}

export function deleteSession(sid) {
  conn().prepare('DELETE FROM sessions WHERE id = ?').run(sid);
}

// Used when a password changes or an account is disabled — every other device
// holding a session for that user is signed out.
export function deleteUserSessions(userId, exceptSid = null) {
  if (exceptSid) {
    conn().prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').run(userId, exceptSid);
  } else {
    conn().prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
  }
}

export function sweepSessions(now = new Date()) {
  conn().prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now.toISOString());
}

/* ---------------- Password reset tokens ---------------- */

/**
 * Record an emailed reset link.
 *
 * Any outstanding token for the account is deleted first, so the newest link is
 * the only one that works. Somebody who clicks "forgot password" three times
 * because the first mail was slow ends up with three emails and one live link —
 * and if they only ever asked once, a second request they did not make kills the
 * link an attacker was sitting on.
 *
 * `tokenHash` is the SHA-256 of the value that went out. The raw token is never
 * passed here and is never stored.
 */
export function createResetToken({ userId, tokenHash, expiresAt, ip }) {
  const c = conn();
  c.prepare('DELETE FROM password_reset_tokens WHERE user_id = ?').run(userId);
  const r = c
    .prepare(
      `INSERT INTO password_reset_tokens (user_id, token_hash, created_at, expires_at, ip)
         VALUES (?, ?, ?, ?, ?)`
    )
    .run(userId, tokenHash, nowIso(), expiresAt, ip || '');
  return Number(r.lastInsertRowid);
}

/**
 * The account a reset token belongs to, or null if the token is unknown, spent
 * or expired — the three are one answer on purpose, because the page that asks
 * gets told "this link is no longer valid" either way.
 */
export function getResetTokenUser(tokenHash, now = new Date()) {
  const row = conn()
    .prepare(
      `SELECT t.id, t.user_id, t.expires_at, t.used_at, u.username, u.email, u.is_active
         FROM password_reset_tokens t JOIN users u ON u.id = t.user_id
        WHERE t.token_hash = ?`
    )
    .get(String(tokenHash));
  if (!row) return null;
  if (row.used_at) return null;
  if (new Date(row.expires_at).getTime() <= now.getTime()) return null;
  // A disabled account is not a route back in. Somebody whose access was
  // revoked must not be able to reset their way past it.
  if (!row.is_active) return null;
  return row;
}

// Spend the token. Conditional on it still being unused so that two tabs
// submitting the same link cannot both go through.
export function useResetToken(id) {
  return (
    conn()
      .prepare('UPDATE password_reset_tokens SET used_at = ? WHERE id = ? AND used_at IS NULL')
      .run(nowIso(), id).changes > 0
  );
}

// Expired and spent rows are of no use to anybody — dropped on the same sweep
// timer as sessions rather than kept as an audit trail, since the only thing
// they record is that somebody forgot a password.
export function sweepResetTokens(now = new Date()) {
  conn()
    .prepare('DELETE FROM password_reset_tokens WHERE expires_at <= ? OR used_at IS NOT NULL')
    .run(now.toISOString());
}

/* ---------------- Settings ---------------- */

export function getSetting(key, fallback = null) {
  const row = conn().prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

export function setSetting(key, value) {
  conn()
    .prepare(
      `INSERT INTO settings (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`
    )
    .run(key, String(value));
}

// Remember where a run was exported, so the link survives and we don't create a
// duplicate spreadsheet every time someone clicks the button.
export function setRunSheetUrl(runId, url) {
  conn().prepare('UPDATE runs SET gsheet_url = ? WHERE id = ?').run(url, runId);
}

export function setSiteSheetId(siteId, sheetId) {
  conn().prepare('UPDATE sites SET gsheet_id = ? WHERE id = ?').run(sheetId || null, siteId);
  return getSite(siteId);
}

/* ---------------- ClickUp tasks ----------------
 *
 * The same principle as setRunSheetUrl above: remember what was already sent, so
 * the button links to it instead of making another one. */

/** Every rule on this site that has been filed, as { ruleId: {id, url} }. Asked
 *  for once per SEO tab render rather than per row — the rows are drawn from one
 *  response and a query each would be dozens for a screen. */
export function clickupTasksForSite(siteId) {
  const rows = conn()
    .prepare('SELECT rule_id, task_id, task_url FROM clickup_tasks WHERE site_id = ?')
    .all(siteId);
  const out = {};
  for (const r of rows) out[r.rule_id] = { id: r.task_id, url: r.task_url || null };
  return out;
}

export function clickupTaskFor(siteId, ruleId) {
  const row = conn()
    .prepare('SELECT task_id, task_url FROM clickup_tasks WHERE site_id = ? AND rule_id = ?')
    .get(siteId, ruleId);
  return row ? { id: row.task_id, url: row.task_url || null } : null;
}

/**
 * Record a filing. Written only after ClickUp has confirmed the task, so a
 * failed send leaves no row and the button stays clickable.
 *
 * ON CONFLICT DO NOTHING rather than an upsert: if a row is already here, the
 * task already exists and the caller should not have got this far. Two people
 * clicking the same row at the same moment is the case that does reach it, and
 * the honest outcome is that the first one wins and the second is told where the
 * task is — not that the second overwrites the pointer to a task it did not see.
 */
export function saveClickupTask({ siteId, ruleId, taskId, taskUrl = null, runId = null, userId = null }) {
  conn()
    .prepare(
      `INSERT INTO clickup_tasks (site_id, rule_id, task_id, task_url, run_id, created_at, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(site_id, rule_id) DO NOTHING`
    )
    .run(siteId, ruleId, String(taskId), taskUrl, runId, nowIso(), userId);
  return clickupTaskFor(siteId, ruleId);
}

/** Forget a filing, so the check can be sent again. For a task deleted in
 *  ClickUp — without this the button would point at a dead link forever. */
export function forgetClickupTask(siteId, ruleId) {
  conn().prepare('DELETE FROM clickup_tasks WHERE site_id = ? AND rule_id = ?').run(siteId, ruleId);
}

/* ---------------- Test cases ---------------- */

const TC_FIELDS = {
  kind: 'kind',
  title: 'title',
  steps: 'steps',
  expected: 'expected',
  ruleType: 'rule_type',
  ruleTarget: 'rule_target',
  ruleUrl: 'rule_url',
  ruleMode: 'rule_mode',
  ruleValue: 'rule_value',
  ruleCaseSensitive: 'rule_case_sensitive',
  enabled: 'enabled',
};
const TC_BOOLS = new Set(['ruleCaseSensitive', 'enabled']);

export function listTestCases(siteId) {
  return conn()
    .prepare('SELECT * FROM test_cases WHERE site_id = ? ORDER BY kind, id')
    .all(siteId);
}

// Every site's own test cases in one list, for the catalogue view.
export function listAllSiteTestCases() {
  return conn()
    .prepare(
      `SELECT t.*, s.name AS site_name
         FROM test_cases t JOIN sites s ON s.id = t.site_id
        WHERE t.site_id IS NOT NULL
        ORDER BY s.name COLLATE NOCASE, t.kind, t.id`
    )
    .all();
}

// Library templates live with site_id NULL — they are never executed, only copied.
export function listLibrary() {
  return conn().prepare('SELECT * FROM test_cases WHERE site_id IS NULL ORDER BY kind, id').all();
}

// Only the automated, enabled cases are handed to the crawler.
export function listAutoTestCases(siteId) {
  return conn()
    .prepare(`SELECT * FROM test_cases WHERE site_id = ? AND kind = 'auto' AND enabled = 1 ORDER BY id`)
    .all(siteId);
}

export function getTestCase(id) {
  return conn().prepare('SELECT * FROM test_cases WHERE id = ?').get(id) || null;
}

export function createTestCase(siteId, tc) {
  const r = conn()
    .prepare(
      `INSERT INTO test_cases
         (site_id, kind, title, steps, expected, rule_type, rule_target, rule_url,
          rule_mode, rule_value, rule_case_sensitive, enabled, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      siteId,
      tc.kind,
      tc.title,
      tc.steps ?? null,
      tc.expected ?? null,
      tc.ruleType ?? null,
      tc.ruleTarget ?? null,
      tc.ruleUrl ?? null,
      tc.ruleMode ?? null,
      tc.ruleValue ?? null,
      tc.ruleCaseSensitive ? 1 : 0,
      tc.enabled === false ? 0 : 1,
      nowIso()
    );
  return getTestCase(Number(r.lastInsertRowid));
}

export function updateTestCase(id, patch) {
  applyPatch('test_cases', id, patch, TC_FIELDS, TC_BOOLS);
  return getTestCase(id);
}

export function deleteTestCase(id) {
  return conn().prepare('DELETE FROM test_cases WHERE id = ?').run(id).changes > 0;
}

// Is this exact test already on the site? Applying a template twice used to
// create a second identical copy, so re-clicking "Apply to sites…" quietly
// multiplied the same rule — and every copy then runs, and fails, separately.
export function hasEquivalentTestCase(sourceId, targetSiteId) {
  const src = getTestCase(sourceId);
  if (!src) return false;
  const row = conn()
    .prepare(
      `SELECT id FROM test_cases
        WHERE site_id = ? AND kind = ? AND title = ?
          AND IFNULL(rule_target,'') = IFNULL(?,'')
          AND IFNULL(rule_url,'')    = IFNULL(?,'')
          AND IFNULL(rule_mode,'')   = IFNULL(?,'')
          AND IFNULL(rule_value,'')  = IFNULL(?,'')
        LIMIT 1`
    )
    .get(targetSiteId, src.kind, src.title, src.rule_target, src.rule_url, src.rule_mode, src.rule_value);
  return !!row;
}

// Copy a test case onto a site (library -> site, or site -> library when
// targetSiteId is null). The copy is independent: editing one never changes the
// other, so applying a template can't retroactively alter a site's history.
export function copyTestCase(sourceId, targetSiteId) {
  const src = getTestCase(sourceId);
  if (!src) return null;
  return createTestCase(targetSiteId, {
    kind: src.kind,
    title: src.title,
    steps: src.steps,
    expected: src.expected,
    ruleType: src.rule_type,
    ruleTarget: src.rule_target,
    ruleUrl: src.rule_url,
    ruleMode: src.rule_mode,
    ruleValue: src.rule_value,
    ruleCaseSensitive: src.rule_case_sensitive,
    enabled: true,
  });
}

/* ---------------- Manual checklist results ---------------- */

// The checklist for a version: every manual test case defined for the site, with
// this run's verdict attached where one has been recorded.
export function manualChecklist(runId, siteId) {
  return conn()
    .prepare(
      `SELECT t.id, t.title, t.steps, t.expected,
              m.status, m.note, m.updated_at,
              u.username AS marked_by
         FROM test_cases t
         LEFT JOIN manual_results m ON m.test_case_id = t.id AND m.run_id = ?
         LEFT JOIN users u ON u.id = m.user_id
        WHERE t.site_id = ? AND t.kind = 'manual' AND t.enabled = 1
        ORDER BY t.id`
    )
    .all(runId, siteId);
}

export function setManualResult(runId, testCaseId, { status, note, userId }) {
  conn()
    .prepare(
      `INSERT INTO manual_results (run_id, test_case_id, status, note, user_id, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(run_id, test_case_id)
       DO UPDATE SET status = excluded.status, note = excluded.note,
                     user_id = excluded.user_id, updated_at = excluded.updated_at`
    )
    .run(runId, testCaseId, status, note || null, userId ?? null, nowIso());
}

// Counts for the version history row.
export function manualSummary(runId) {
  const rows = conn()
    .prepare('SELECT status, COUNT(*) AS n FROM manual_results WHERE run_id = ? GROUP BY status')
    .all(runId);
  const out = { pass: 0, fail: 0, skip: 0 };
  for (const r of rows) if (r.status in out) out[r.status] = r.n;
  return out;
}

/* ---------------- Reviews ---------------- */

// The stored screenshot is deliberately left out of every list and lookup: it
// is megabytes of PNG, and only the one endpoint that streams it wants it.
const REVIEW_COLS = `
  r.id, r.site_id, r.run_id, r.token, r.proxy_key, r.title, r.url, r.status,
  r.deadline, r.capture_mode, r.frame_reason, r.page_height, r.viewport_w,
  r.captured_at, r.created_at, r.revoked
`;

// Comment counts come with the review everywhere it is shown — "3 open" is the
// only thing anyone wants to know about a review at a glance.
//
// Counted in threads, not rows: only a top-level comment can be resolved, so
// counting replies too would give a number that never reaches zero however much
// of the feedback had been dealt with. `last_comment_at` does span replies,
// because a reply is still activity worth surfacing.
const REVIEW_WITH_COUNTS = `
  SELECT ${REVIEW_COLS},
         s.name     AS site_name,
         u.username AS created_by,
         (SELECT COUNT(*) FROM review_comments c
           WHERE c.review_id = r.id AND c.parent_id IS NULL) AS comment_count,
         (SELECT COUNT(*) FROM review_comments c
           WHERE c.review_id = r.id AND c.parent_id IS NULL
             AND c.status != 'resolved')                     AS open_count,
         (SELECT COUNT(*) FROM review_comments c
           WHERE c.review_id = r.id)                         AS reply_count,
         (SELECT MAX(created_at) FROM review_comments c
           WHERE c.review_id = r.id)                         AS last_comment_at
    FROM reviews r
    LEFT JOIN sites s ON s.id = r.site_id
    LEFT JOIN users u ON u.id = r.created_by
`;

export function createReview({
  siteId = null,
  runId = null,
  token,
  title,
  url,
  deadline = null,
  viewportW = 1440,
  createdBy = null,
}) {
  const r = conn()
    .prepare(
      `INSERT INTO reviews (site_id, run_id, token, proxy_key, title, url, deadline,
                            viewport_w, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      siteId, runId, token, newProxyKeyForMigration(), title, url, deadline,
      viewportW, createdBy, nowIso()
    );
  return getReview(Number(r.lastInsertRowid));
}

export function getReview(id) {
  return conn().prepare(`${REVIEW_WITH_COUNTS} WHERE r.id = ?`).get(id) || null;
}

// Resolve a share link. Revoked tokens never match, so a revoked link is
// indistinguishable from one that never existed.
export function reviewByToken(token) {
  return (
    conn().prepare(`${REVIEW_WITH_COUNTS} WHERE r.token = ? AND r.revoked = 0`).get(token) || null
  );
}

// The review that holds a page's comments, found by the page itself.
//
// This is how the Compare pane picks its pins up again: it has a URL typed into
// a form and no id, and the comments left on that page last time are the whole
// point of coming back to it.
//
// Closed and revoked rows never match, and the newest live one wins. A closed
// review is a thread somebody signed off, and quietly adding new feedback to it
// from another screen would reopen a decision that was made deliberately — so
// the caller creates a fresh review instead.
export function reviewByUrl(url) {
  return (
    conn()
      .prepare(
        `${REVIEW_WITH_COUNTS}
          WHERE r.url = ? AND r.revoked = 0 AND r.status != 'closed'
          ORDER BY r.created_at DESC, r.id DESC
          LIMIT 1`
      )
      .get(url) || null
  );
}

// Resolve a review from the label its page is proxied under. Revoked reviews
// never match, so revoking a link also kills its proxy host.
export function reviewByProxyKey(key) {
  return (
    conn().prepare(`${REVIEW_WITH_COUNTS} WHERE r.proxy_key = ? AND r.revoked = 0`).get(key) || null
  );
}

// `siteId` narrows the list to one site; omit it for every review.
export function listReviews(siteId = null) {
  const where = siteId ? 'WHERE r.site_id = ?' : '';
  const sql = `${REVIEW_WITH_COUNTS} ${where} ORDER BY r.created_at DESC`;
  const stmt = conn().prepare(sql);
  return siteId ? stmt.all(siteId) : stmt.all();
}

const REVIEW_FIELDS = { title: 'title', status: 'status', deadline: 'deadline', revoked: 'revoked' };
const REVIEW_BOOLS = new Set(['revoked']);

export function updateReview(id, patch) {
  applyPatch('reviews', id, patch, REVIEW_FIELDS, REVIEW_BOOLS);
  return getReview(id);
}

/* ---------------- Captures ---------------- */

// Record how the page presented itself at one device width, and the screenshot
// if one was needed. Written on create, and the first time a reviewer asks for
// a width nobody has looked at yet — never again after that.
//
// The review's own row is updated too when this is its primary width, so the
// backoffice list can keep reading capture_mode straight off it.
export function saveReviewCapture(
  reviewId,
  { device, path = '/', width, mode, frameReason = null, pageHeight = null, shot = null,
    primary = false }
) {
  const at = nowIso();
  conn()
    .prepare(
      `INSERT INTO review_captures
         (review_id, device, path, width, mode, frame_reason, page_height, shot, captured_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(review_id, device, path) DO UPDATE SET
         width = excluded.width, mode = excluded.mode,
         frame_reason = excluded.frame_reason, page_height = excluded.page_height,
         shot = excluded.shot, captured_at = excluded.captured_at`
    )
    .run(reviewId, device, path, width, mode, frameReason, pageHeight, shot, at);

  // Only the page the review opens on is copied onto the review row. That copy
  // exists so the backoffice list stays one query, and the list shows the
  // review — not whichever page a reviewer wandered onto. The caller says which
  // that is, because only it knows the review's URL.
  if (primary) {
    conn()
      .prepare(
        `UPDATE reviews
            SET capture_mode = ?, frame_reason = ?, page_height = ?, captured_at = ?
          WHERE id = ? AND viewport_w = ?`
      )
      .run(mode, frameReason, pageHeight, at, reviewId, width);
  }

  return getReviewCapture(reviewId, device, path);
}

// How many distinct pages of one review may be captured. Browsing is free —
// the proxy streams and stores nothing — but commenting needs an image, and an
// image is a real page load plus a few megabytes. Without a ceiling a reviewer
// clicking through a shop would quietly ask for hundreds.
export const MAX_CAPTURED_PATHS = 25;

/** Distinct pages of a review that have been captured. */
export function countReviewCapturePaths(reviewId) {
  return (
    conn()
      .prepare('SELECT COUNT(DISTINCT path) AS n FROM review_captures WHERE review_id = ?')
      .get(reviewId)?.n || 0
  );
}

/**
 * Make room for another page, and say whether there is any.
 *
 * Evicts the least recently captured page that nobody has commented on. A page
 * holding comments is never dropped — its comments are pinned to that image,
 * and losing it would leave feedback pointing at nothing — and neither is the
 * page the review opens on. So a review full of commented pages returns false
 * rather than silently throwing work away, and the caller says so.
 */
export function makeRoomForCapture(reviewId, entryPath = '/', cap = MAX_CAPTURED_PATHS) {
  while (countReviewCapturePaths(reviewId) >= cap) {
    const victim = conn()
      .prepare(
        `SELECT path FROM review_captures
          WHERE review_id = ? AND path <> ?
            AND path NOT IN (SELECT path FROM review_comments WHERE review_id = ? AND path IS NOT NULL)
          GROUP BY path
          -- Ties broken by insertion order: two pages captured in the same
          -- millisecond must still evict in a defined order, or which one goes
          -- depends on the query plan.
          ORDER BY MAX(captured_at) ASC, MIN(rowid) ASC
          LIMIT 1`
      )
      .get(reviewId, entryPath, reviewId);
    if (!victim) return false;
    conn()
      .prepare('DELETE FROM review_captures WHERE review_id = ? AND path = ?')
      .run(reviewId, victim.path);
  }
  return true;
}

// `has_shot` rather than the blob itself: the page needs to know an image
// exists — it is the surface comments are pinned on — without any caller having
// to move megabytes of PNG to find out.
const CAPTURE_COLS = `
  review_id, device, path, width, mode, frame_reason, page_height, captured_at,
  shot IS NOT NULL AS has_shot
`;

export function getReviewCapture(reviewId, device, path = '/') {
  return (
    conn()
      .prepare(
        `SELECT ${CAPTURE_COLS} FROM review_captures
          WHERE review_id = ? AND device = ? AND path = ?`
      )
      .get(reviewId, device, path) || null
  );
}

export function listReviewCaptures(reviewId) {
  return conn()
    .prepare(
      `SELECT ${CAPTURE_COLS} FROM review_captures WHERE review_id = ?
        ORDER BY path = '/' DESC, path ASC, width DESC`
    )
    .all(reviewId);
}

export function getReviewCaptureShot(reviewId, device, path = '/') {
  const row = conn()
    .prepare('SELECT shot FROM review_captures WHERE review_id = ? AND device = ? AND path = ?')
    .get(reviewId, device, path);
  return row && row.shot ? Buffer.from(row.shot) : null;
}

export function deleteReview(id) {
  return conn().prepare('DELETE FROM reviews WHERE id = ?').run(id).changes > 0;
}

// Unresolved threads across every live review — the number on the header link.
// Replies are excluded for the same reason as above: they cannot be resolved,
// so counting them would leave a badge that never clears.
//
// Asked as "not resolved" rather than by naming the statuses that do count.
// There are four now, three of them mean the work is not finished, and a fifth
// added later would mean that too — a list here would have to be remembered,
// and the one that was forgotten would silently vanish from the badge.
export function countOpenReviewComments() {
  const row = conn()
    .prepare(
      `SELECT COUNT(*) AS n
         FROM review_comments c JOIN reviews r ON r.id = c.review_id
        WHERE c.status != 'resolved' AND c.parent_id IS NULL
          AND r.revoked = 0 AND r.status != 'closed'`
    )
    .get();
  return row ? row.n : 0;
}

/* ---------------- Review comments ---------------- */

export function addReviewComment(
  reviewId,
  { parentId = null, authorName, authorEmail = null, authorUser = null, body, xPct = null,
    yPx = null, viewportW = null, device = null, label = null, ip = null, path = null,
    verifiedAt = null, userAgent = null, screenW = null, screenH = null }
) {
  const r = conn()
    .prepare(
      `INSERT INTO review_comments (review_id, parent_id, author_name, author_email, author_user,
                                    body, x_pct, y_px, viewport_w, device, label, created_at,
                                    ip, path, author_verified_at, user_agent, screen_w, screen_h)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      reviewId, parentId, authorName, authorEmail, authorUser,
      body, xPct, yPx, viewportW, device, label, nowIso(), ip, path, verifiedAt,
      userAgent, screenW, screenH
    );
  return getReviewComment(Number(r.lastInsertRowid));
}

export function getReviewComment(id) {
  return conn().prepare('SELECT * FROM review_comments WHERE id = ?').get(id) || null;
}

// Oldest first: pins are numbered in the order they were placed, and that
// numbering has to be stable every time the review is opened.
export function listReviewComments(reviewId) {
  return conn()
    .prepare('SELECT * FROM review_comments WHERE review_id = ? ORDER BY created_at, id')
    .all(reviewId);
}

// The caller has already checked the status is one the app knows — see
// validCommentStatus in lib/reviews.js, which is the only thing that decides
// what a status may be.
//
// resolved_by and resolved_at are written together with it rather than left to
// drift: moving a comment back out of Resolved clears both, so a comment that
// says "resolved by Priya" is always one that is resolved now, not one that
// was once.
export function setReviewCommentStatus(id, status, resolvedBy) {
  const done = status === 'resolved';
  conn()
    .prepare('UPDATE review_comments SET status = ?, resolved_by = ?, resolved_at = ? WHERE id = ?')
    .run(status, done ? resolvedBy || null : null, done ? nowIso() : null, id);
  return getReviewComment(id);
}

/** Hand a comment to somebody, or to nobody when `assignee` is null. */
export function setReviewCommentAssignee(id, assignee) {
  conn()
    .prepare('UPDATE review_comments SET assignee = ? WHERE id = ?')
    .run(assignee || null, id);
  return getReviewComment(id);
}

// Tagging after the fact. A label used to be a decision made in the two seconds
// before pressing Comment, which is the worst moment to make it: the reviewer
// is thinking about what is wrong, not about how to file it. The caller checks
// the name against the review's vocabulary first — an unknown one is stored as
// no label rather than inventing a tag nothing else in the app knows about.
export function setReviewCommentLabel(id, label) {
  conn().prepare('UPDATE review_comments SET label = ? WHERE id = ?').run(label || null, id);
  return getReviewComment(id);
}

export function deleteReviewComment(id) {
  return conn().prepare('DELETE FROM review_comments WHERE id = ?').run(id).changes > 0;
}

/* ---------------- Mentions ---------------- */

// The distinct people who have commented on a review — one half of what `@`
// offers, the other being the user accounts. Grouped by address rather than by
// name, because two people can share a name and must not share a mention; a row
// from before addresses were collected has none and groups by name instead.
export function listReviewAuthors(reviewId) {
  return conn()
    .prepare(
      `SELECT author_name, author_email
         FROM review_comments
        WHERE review_id = ?
        GROUP BY LOWER(COALESCE(author_email, author_name))
        ORDER BY MIN(created_at)`
    )
    .all(reviewId);
}

/** Written after the comment, like its attachments — see addReviewCommentFiles. */
export function addReviewCommentMentions(commentId, people) {
  if (!people?.length) return [];
  const ins = conn().prepare(
    `INSERT OR IGNORE INTO review_comment_mentions (comment_id, person_id, kind, name, email)
     VALUES (?, ?, ?, ?, ?)`
  );
  for (const p of people) ins.run(commentId, p.id, p.kind, p.name, p.email || null);
  return listReviewCommentMentions(commentId);
}

export function listReviewCommentMentions(commentId) {
  return conn()
    .prepare('SELECT * FROM review_comment_mentions WHERE comment_id = ? ORDER BY rowid')
    .all(commentId);
}

/** Every mention on a review, grouped by the comment it belongs to. One query. */
export function reviewMentionsByComment(reviewId) {
  const rows = conn()
    .prepare(
      `SELECT m.* FROM review_comment_mentions m
         JOIN review_comments c ON c.id = m.comment_id
        WHERE c.review_id = ?
        ORDER BY m.rowid`
    )
    .all(reviewId);
  const out = new Map();
  for (const r of rows) {
    const at = out.get(r.comment_id);
    if (at) at.push(r);
    else out.set(r.comment_id, [r]);
  }
  return out;
}

export function markMentionNotified(commentId, personId) {
  conn()
    .prepare(
      'UPDATE review_comment_mentions SET notified_at = ? WHERE comment_id = ? AND person_id = ?'
    )
    .run(nowIso(), commentId, personId);
}

/* ---------------- Attached images ----------------
   See lib/attachments.js. Everything below deals in rows; the decisions about
   what may be stored at all live there. */

// The columns that are not megabytes. Every list and lookup uses these: the
// blob is wanted by exactly one route, and carrying it into a comment list
// would put every picture on the review into one JSON response.
const FILE_COLS = 'id, comment_id, mime, width, height, name, created_at';

/**
 * Attach images to a comment that has just been written.
 *
 * In one transaction with nothing else on purpose — the caller has already
 * saved the comment, and a half-attached comment is better than a lost one: the
 * reviewer's words are the part that cannot be reproduced by trying again.
 */
export function addReviewCommentFiles(commentId, files = []) {
  if (!files.length) return [];
  const c = conn();
  const stmt = c.prepare(
    `INSERT INTO review_comment_files (comment_id, mime, bytes, width, height, name, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  );
  const at = nowIso();
  const ids = [];
  c.exec('BEGIN');
  try {
    for (const f of files) {
      const r = stmt.run(commentId, f.mime, f.bytes, f.width, f.height, f.name, at);
      ids.push(Number(r.lastInsertRowid));
    }
    c.exec('COMMIT');
  } catch (err) {
    c.exec('ROLLBACK');
    throw err;
  }
  return listFilesByIds(ids);
}

function listFilesByIds(ids) {
  if (!ids.length) return [];
  const holes = ids.map(() => '?').join(', ');
  return conn()
    .prepare(`SELECT ${FILE_COLS} FROM review_comment_files WHERE id IN (${holes}) ORDER BY id`)
    .all(...ids);
}

/**
 * Every attached image across a whole review, so a comment list can be answered
 * in two queries rather than one per comment.
 */
export function listReviewFiles(reviewId) {
  return conn()
    .prepare(
      `SELECT f.id, f.comment_id, f.mime, f.width, f.height, f.name, f.created_at
         FROM review_comment_files f
         JOIN review_comments c ON c.id = f.comment_id
        WHERE c.review_id = ?
        ORDER BY f.id`
    )
    .all(reviewId);
}

/**
 * One image's bytes, reachable only through the review that owns it.
 *
 * The review id is part of the query rather than checked afterwards. A guest
 * holding one link must not be able to read another review's attachments by
 * guessing an id, and the safest place to enforce that is the WHERE clause —
 * not a comparison a later edit can forget to make.
 */
export function getReviewFile(reviewId, fileId) {
  const row = conn()
    .prepare(
      `SELECT f.id, f.mime, f.name, f.bytes
         FROM review_comment_files f
         JOIN review_comments c ON c.id = f.comment_id
        WHERE c.review_id = ? AND f.id = ?`
    )
    .get(reviewId, fileId);
  return row ? { ...row, bytes: Buffer.from(row.bytes) } : null;
}

/**
 * How much a review's attachments currently weigh, for the ceiling in
 * lib/attachments.js. Summed rather than tracked on the review row: a counter
 * would have to be kept right through every delete and cascade, and this is one
 * query on an indexed column.
 */
export function reviewFileBytes(reviewId) {
  return (
    conn()
      .prepare(
        `SELECT COALESCE(SUM(LENGTH(f.bytes)), 0) AS n
           FROM review_comment_files f
           JOIN review_comments c ON c.id = f.comment_id
          WHERE c.review_id = ?`
      )
      .get(reviewId)?.n || 0
  );
}

/* ---------------- Reviewer identity ---------------- */

/**
 * Store a freshly minted code, replacing any the address already had.
 *
 * Replacing rather than accumulating is what makes "Resend" mean what a
 * reviewer expects: the newest code is the one in their inbox, and the one they
 * gave up on cannot still be entered. It also means the attempt counter cannot
 * be reset by asking again — the throttle in lib/reviewers.js caps the asking.
 */
export function createReviewerCode({ email, codeHash, expiresAt, ip }) {
  const c = conn();
  c.prepare('DELETE FROM reviewer_codes WHERE email = ?').run(email);
  const r = c
    .prepare(
      `INSERT INTO reviewer_codes (email, code_hash, created_at, expires_at, ip)
         VALUES (?, ?, ?, ?, ?)`
    )
    .run(email, codeHash, nowIso(), expiresAt, ip || '');
  return Number(r.lastInsertRowid);
}

// The code an address is currently waiting on, spent or not. Expiry and the
// attempt cap are judged by the caller (lib/reviewers.js owns both numbers), so
// this answers "which row" and nothing else.
export function reviewerCode(email) {
  return (
    conn()
      .prepare('SELECT * FROM reviewer_codes WHERE email = ? ORDER BY id DESC LIMIT 1')
      .get(String(email)) || null
  );
}

/** Charge a guess. Returns the attempt count *after* this one. */
export function bumpReviewerCodeAttempt(id) {
  const c = conn();
  c.prepare('UPDATE reviewer_codes SET attempts = attempts + 1 WHERE id = ?').run(id);
  const row = c.prepare('SELECT attempts FROM reviewer_codes WHERE id = ?').get(id);
  return row ? row.attempts : 0;
}

/**
 * Spend the code. Conditional on it still being unused, so two tabs submitting
 * the same one cannot both be handed a session.
 */
export function useReviewerCode(id) {
  return (
    conn()
      .prepare('UPDATE reviewer_codes SET used_at = ? WHERE id = ? AND used_at IS NULL')
      .run(nowIso(), id).changes > 0
  );
}

export function deleteReviewerCode(id) {
  return conn().prepare('DELETE FROM reviewer_codes WHERE id = ?').run(id).changes > 0;
}

export function createReviewerSession({ tokenHash, email, expiresAt, ip }) {
  const r = conn()
    .prepare(
      `INSERT INTO reviewer_sessions (token_hash, email, created_at, expires_at, ip)
         VALUES (?, ?, ?, ?, ?)`
    )
    .run(tokenHash, email, nowIso(), expiresAt, ip || '');
  return Number(r.lastInsertRowid);
}

export function reviewerSessionByHash(tokenHash) {
  return (
    conn().prepare('SELECT * FROM reviewer_sessions WHERE token_hash = ?').get(String(tokenHash)) ||
    null
  );
}

// Not a rolling expiry: thirty days from proving the address is thirty days,
// and extending it on use would mean an active reviewer never re-proves it. This
// is here so a stale row can be told apart from an abandoned one.
export function touchReviewerSession(id) {
  conn().prepare('UPDATE reviewer_sessions SET last_used_at = ? WHERE id = ?').run(nowIso(), id);
}

export function deleteReviewerSession(tokenHash) {
  return (
    conn().prepare('DELETE FROM reviewer_sessions WHERE token_hash = ?').run(String(tokenHash))
      .changes > 0
  );
}

// Spent, expired and abandoned rows, dropped on the same sweep as the reset
// tokens. Neither table is a record of anything — a used code is not an audit
// trail, it is a value that must never work twice.
export function sweepReviewerIdentity(now = new Date()) {
  const iso = now.toISOString();
  const c = conn();
  c.prepare('DELETE FROM reviewer_codes WHERE expires_at <= ? OR used_at IS NOT NULL').run(iso);
  c.prepare('DELETE FROM reviewer_sessions WHERE expires_at <= ?').run(iso);
}

/* ---------------- Review labels ---------------- */

// Global labels plus this site's own. Ordered so the shared vocabulary comes
// first and the list doesn't reshuffle as site labels are added.
export function listReviewLabels(siteId = null) {
  return conn()
    .prepare(
      `SELECT * FROM review_labels
        WHERE site_id IS NULL OR site_id = ?
        ORDER BY site_id IS NOT NULL, id`
    )
    .all(siteId ?? -1);
}

export function createReviewLabel({ siteId = null, name, colour = '#bfa660' }) {
  const r = conn()
    .prepare('INSERT INTO review_labels (site_id, name, colour) VALUES (?, ?, ?)')
    .run(siteId, name, colour);
  return conn().prepare('SELECT * FROM review_labels WHERE id = ?').get(Number(r.lastInsertRowid));
}

export function deleteReviewLabel(id) {
  return conn().prepare('DELETE FROM review_labels WHERE id = ?').run(id).changes > 0;
}
