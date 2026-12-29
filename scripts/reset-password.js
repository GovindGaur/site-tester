// Account recovery from the command line, for when nobody can sign in.
//
// This works directly on data.db and does not need the server to be running.
// That is safe by design: anyone who can read data.db can already read the
// session table, so filesystem access *is* the trust boundary here. Keep the
// database file protected and this tool is no weaker than the app itself.
//
// People reset their own passwords by email now (Forgot password on the sign-in
// page), so this is the break-glass path: SMTP is down or unconfigured, or the
// mailbox itself is unreachable.
//
//   node scripts/reset-password.js                       list accounts
//   node scripts/reset-password.js <who> <password>      set a password
//   node scripts/reset-password.js <who> <password> --create --email=a@b.com
//                                                        create if missing
//   node scripts/reset-password.js <who> <password> --superadmin
//                                                        also make them a super admin
//
// <who> is a username or an email address — whichever you have to hand.
import { hashPassword, validatePassword, validateUsername } from '../lib/auth.js';
import * as db from '../lib/db.js';

const [, , who, password, ...flags] = process.argv;
const create = flags.includes('--create');
const promote = flags.includes('--superadmin');
const emailFlag = (flags.find((f) => f.startsWith('--email=')) || '').slice('--email='.length).trim();

db.openDb();

function listAccounts() {
  const users = db.listUsers();
  if (!users.length) {
    console.log('\n  No accounts exist yet.');
    console.log('  Start the server and open http://localhost:3000 — it will offer first-run setup.\n');
    return;
  }
  console.log(`\n  ${users.length} account(s):\n`);
  for (const u of users) {
    const state = u.is_active ? 'active' : 'DISABLED';
    const role = u.role === db.SUPERADMIN ? 'super admin' : 'user';
    const seen = u.last_login_at ? new Date(u.last_login_at).toLocaleString() : 'never signed in';
    console.log(
      `    ${u.username.padEnd(20)} ${String(u.email || '(none)').padEnd(28)} ${role.padEnd(12)} ${state.padEnd(9)} last sign-in: ${seen}`
    );
  }
  console.log('\n  The middle column is what they sign in with.');
  console.log('\n  To reset one:');
  console.log('    npm run reset-password -- <username-or-email> "<new password>"\n');
}

function fail(message) {
  console.error(`\n  ${message}\n`);
  process.exit(1);
}

if (!who || !password) {
  listAccounts();
  process.exit(0);
}

// Either identifier works. Email first, since that is what people sign in with
// and so the one they are most likely to be holding.
const existing = db.getUserByEmailForLogin(who) || db.getUserByUsername(who);

if (!existing && !create) {
  console.error(`\n  No account matching "${who}".`);
  const names = db.listUsers().map((u) => `${u.username} <${u.email}>`);
  if (names.length) console.error(`  Existing accounts: ${names.join(', ')}`);
  console.error(`\n  To create it instead, add --create and an address:`);
  console.error(`    npm run reset-password -- ${who} "<password>" --create --email=someone@example.com\n`);
  process.exit(1);
}

if (existing) {
  const pwErr = validatePassword(password, existing.username);
  if (pwErr) fail(pwErr);

  db.setUserPassword(existing.id, hashPassword(password));
  // Any session opened with the old password is no longer trustworthy.
  db.deleteUserSessions(existing.id);
  // A reset is also the fix for an account that was disabled, so re-enable it.
  if (!existing.is_active) db.setUserActive(existing.id, true);
  if (promote) db.setUserRole(existing.id, db.SUPERADMIN);

  console.log(`\n  Password updated for "${existing.username}".`);
  console.log(`  They sign in with ${existing.email}.`);
  if (!existing.is_active) console.log('  The account was disabled — it has been re-enabled.');
  if (promote) console.log('  The account is now a super admin.');
  console.log('  All existing sessions for this account were signed out.\n');
} else {
  // Creating: <who> is the username, and an address is required because it is
  // what the new account will sign in with.
  const nameErr = validateUsername(who);
  if (nameErr) fail(nameErr);
  const pwErr = validatePassword(password, who);
  if (pwErr) fail(pwErr);

  if (!emailFlag) {
    fail(
      'A new account needs an email address — it is what they sign in with.\n' +
        `    npm run reset-password -- ${who} "<password>" --create --email=someone@example.com`
    );
  }
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(emailFlag)) fail(`"${emailFlag}" is not a valid email address`);
  const clash = db.userByEmail(emailFlag);
  if (clash) fail(`${clash.username} already uses ${emailFlag}. Each account needs its own address.`);

  const user = db.createUser({
    username: who,
    email: emailFlag,
    passwordHash: hashPassword(password),
    role: promote ? db.SUPERADMIN : 'user',
  });
  console.log(`\n  Created account "${user.username}"${promote ? ' as a super admin' : ''}.`);
  console.log(`  They sign in with ${user.email}.\n`);
}

console.log('  Sign in at http://localhost:3000\n');
