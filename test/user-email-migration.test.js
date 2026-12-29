// Bringing a database created before email was the credential up to the shape
// that requires one.
//
// This is the riskiest part of the change and the only one that can strand an
// existing install: signing in is by email, so an account without one cannot
// sign in, and `users.email` used to be an optional contact field that nothing
// was ever sent to. The rules the tests below pin:
//
//   * an account with no address, or two accounts sharing one, blocks the
//     rebuild rather than failing it — a migration that throws leaves an
//     install that cannot start and cannot be fixed
//   * usersNeedingEmail() names exactly those accounts, which is what the
//     server refuses to start on and what `npm run set-emails` walks through
//   * once they are fixed, the next open rebuilds, keeps every row, and keeps
//     the sessions pointing at them
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// The users table exactly as it was before this change: email added by a
// migration, nullable, with no uniqueness of its own.
const LEGACY_SCHEMA = `
  CREATE TABLE users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    username      TEXT    NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT    NOT NULL,
    is_active     INTEGER NOT NULL DEFAULT 1,
    created_at    TEXT    NOT NULL,
    last_login_at TEXT,
    role          TEXT,
    permissions   TEXT,
    email         TEXT
  );
  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL, expires_at TEXT NOT NULL, ip TEXT, user_agent TEXT
  );
  CREATE TABLE password_resets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    message TEXT, status TEXT NOT NULL DEFAULT 'pending', requested_at TEXT NOT NULL,
    resolved_at TEXT, resolved_by INTEGER, ip TEXT
  );
`;

let seq = 0;
const tempDbs = [];

function legacyDb(rows) {
  const file = path.join(os.tmpdir(), `site-tester-migrate-${process.pid}-${seq++}.db`);
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(file + suffix, { force: true });
  tempDbs.push(file);
  const db = new DatabaseSync(file);
  db.exec(LEGACY_SCHEMA);
  for (const [i, r] of rows.entries()) {
    db.prepare(
      'INSERT INTO users (username, password_hash, created_at, role, email) VALUES (?, ?, ?, ?, ?)'
    ).run(r.username, 'hash', `2024-01-0${i + 1}`, r.role || 'user', r.email ?? null);
  }
  db.prepare('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, 1, ?, ?)').run(
    'sid-1',
    '2024-01-01',
    '2099-01-01'
  );
  db.prepare('INSERT INTO password_resets (user_id, requested_at) VALUES (1, ?)').run('2024-01-05');
  db.close();
  return file;
}

/**
 * Run lib/db.js openDb() over a file in a process of its own.
 *
 * A child rather than an import because openDb() caches its connection in a
 * module-level variable, so a second call in this process would hand back the
 * first database whatever file it was given — and every test here needs a fresh
 * one. It also means a migration that throws shows up as a failed exit rather
 * than as a poisoned module for everything after it.
 */
function openWithMigrations(file) {
  const script = `
    const db = await import(${JSON.stringify(new URL('../lib/db.js', import.meta.url).href)});
    db.openDb(process.env.DB_FILE);
    process.stdout.write(JSON.stringify(db.usersNeedingEmail()));
  `;
  const out = execFileSync(
    process.execPath,
    ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', script],
    { cwd: ROOT, env: { ...process.env, DB_FILE: file }, encoding: 'utf8' }
  );
  return JSON.parse(out);
}

const inspect = (file) => {
  const db = new DatabaseSync(file, { readOnly: true });
  const cols = db.prepare('PRAGMA table_info(users)').all();
  const tables = db
    .prepare(`SELECT name FROM sqlite_master WHERE type='table'`)
    .all()
    .map((r) => r.name);
  const users = db.prepare('SELECT id, username, email, role, permissions FROM users ORDER BY id').all();
  const sessions = db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n;
  db.close();
  return {
    tables,
    users,
    sessions,
    emailRequired: cols.find((c) => c.name === 'email')?.notnull === 1,
  };
};

test.after(() => {
  for (const file of tempDbs) {
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        fs.rmSync(file + suffix, { force: true });
      } catch {
        /* temp directory tidiness, not a test result */
      }
    }
  }
});

test('an account with no address blocks the rebuild and is named', () => {
  const file = legacyDb([
    { username: 'boss', email: 'boss@example.test', role: 'superadmin' },
    { username: 'nomail', email: null },
  ]);
  const blocked = openWithMigrations(file);

  assert.deepEqual(
    blocked.missing.map((u) => u.username),
    ['nomail']
  );
  assert.deepEqual(blocked.duplicates, []);

  const after = inspect(file);
  // Left exactly as it was: the rebuild would fail on the constraint, and
  // failing here is an install that cannot start and cannot be fixed.
  assert.equal(after.emailRequired, false, 'the column was not tightened');
  assert.equal(after.users.length, 2, 'nobody was dropped');
  assert.equal(after.users[1].email, null, 'and nothing was invented for them');
});

test('a shared address blocks it too, and both holders are named', () => {
  const file = legacyDb([
    { username: 'boss', email: 'boss@example.test', role: 'superadmin' },
    { username: 'dupe1', email: 'shared@example.test' },
    // Uniqueness is case-insensitive, so this is the same address.
    { username: 'dupe2', email: 'SHARED@example.test' },
  ]);
  const blocked = openWithMigrations(file);

  assert.deepEqual(blocked.missing, []);
  assert.equal(blocked.duplicates.length, 1);
  assert.equal(blocked.duplicates[0].email, 'shared@example.test');
  assert.match(blocked.duplicates[0].usernames, /dupe1/);
  assert.match(blocked.duplicates[0].usernames, /dupe2/);
  assert.equal(inspect(file).emailRequired, false);
});

test('the retired reset-request table goes even while the rebuild is blocked', () => {
  // The two are independent: the queue is gone whatever state the email column
  // is in, and its rows recorded nothing the app still reads.
  const file = legacyDb([{ username: 'nomail', email: null }]);
  openWithMigrations(file);
  const after = inspect(file);
  assert.ok(!after.tables.includes('password_resets'));
  assert.ok(after.tables.includes('password_reset_tokens'));
});

test('once every account has its own address, the next open rebuilds', () => {
  const file = legacyDb([
    { username: 'boss', email: 'boss@example.test', role: 'superadmin' },
    { username: 'jane', email: '  jane@example.test  ' },
  ]);
  const ready = openWithMigrations(file);
  assert.deepEqual(ready, { missing: [], duplicates: [] });

  const after = inspect(file);
  assert.equal(after.emailRequired, true);
  assert.deepEqual(
    after.users.map((u) => [u.username, u.email]),
    [
      ['boss', 'boss@example.test'],
      // Stored as typed before this column was the login key; normalised now
      // rather than making every lookup trim.
      ['jane', 'jane@example.test'],
    ]
  );
  assert.equal(after.users[0].role, 'superadmin', 'the role column survived');
  // Sessions reference users(id). The rebuild drops and recreates that table,
  // so without foreign keys off around it the cascade would sign everybody out.
  assert.equal(after.sessions, 1, 'existing sessions survived');
});

test('after the rebuild the database itself refuses a blank or duplicate address', () => {
  const file = legacyDb([{ username: 'boss', email: 'boss@example.test', role: 'superadmin' }]);
  openWithMigrations(file);
  assert.equal(inspect(file).emailRequired, true);

  const db = new DatabaseSync(file);
  assert.throws(
    () =>
      db
        .prepare('INSERT INTO users (username, password_hash, created_at) VALUES (?, ?, ?)')
        .run('nomail', 'h', 'now'),
    /NOT NULL/i,
    'an account with no address cannot be written at all'
  );
  assert.throws(
    () =>
      db
        .prepare('INSERT INTO users (username, email, password_hash, created_at) VALUES (?, ?, ?, ?)')
        .run('shouty', 'BOSS@EXAMPLE.TEST', 'h', 'now'),
    /UNIQUE/i,
    'and the same address in a different case is the same address'
  );
  db.close();
});

test('a database created fresh needs no migration at all', () => {
  const file = path.join(os.tmpdir(), `site-tester-fresh-${process.pid}-${seq++}.db`);
  // Clear any leftover first, exactly as legacyDb() above does. The name is
  // only unique per pid, the teardown cannot always unlink it on Windows, and
  // this test's whole claim is about a database that is *fresh* — opening a
  // recycled pid's leftover would test the opposite of what it says.
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(file + suffix, { force: true });
  tempDbs.push(file);
  const ready = openWithMigrations(file);
  assert.deepEqual(ready, { missing: [], duplicates: [] });
  const after = inspect(file);
  assert.equal(after.emailRequired, true, 'required from the first CREATE TABLE');
  assert.ok(!after.tables.includes('password_resets'));
  assert.ok(after.tables.includes('password_reset_tokens'));
});
