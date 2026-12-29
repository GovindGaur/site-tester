// Fill in the email addresses an older database is missing.
//
// Signing in is by email. A database created before that is allowed to hold
// accounts with no address, or two accounts sharing one — and both mean somebody
// cannot log in, so the server refuses to start until they are fixed and points
// here. This is the fixing.
//
//   node scripts/set-emails.js          walk through everything that needs one
//   node scripts/set-emails.js --check  list them and exit, changing nothing
//
// Works directly on data.db and does not need the server running — the same
// trust boundary as scripts/reset-password.js: anyone who can read the database
// can already read the session table.
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import * as db from '../lib/db.js';

const checkOnly = process.argv.includes('--check');

db.openDb();

// The same loose shape test the API applies — see readEmail() in server.js. What
// proves an address works is a message arriving at it, not a regex.
const looksLikeEmail = (s) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s);

const { missing, duplicates } = db.usersNeedingEmail();

if (!missing.length && !duplicates.length) {
  console.log('\n  Every account has its own email address. Nothing to do.');
  console.log('  The server will tighten the column on its next start.\n');
  process.exit(0);
}

console.log('');
if (missing.length) {
  console.log(`  ${missing.length} account(s) have no email address:\n`);
  for (const u of missing) {
    console.log(`    id ${String(u.id).padEnd(4)} ${u.username}${u.role === db.SUPERADMIN ? '  (super admin)' : ''}`);
  }
  console.log('');
}
if (duplicates.length) {
  console.log('  These addresses are shared by more than one account:\n');
  for (const d of duplicates) console.log(`    ${d.email}  —  ${d.usernames}`);
  console.log('');
}

if (checkOnly) {
  console.log('  Run `npm run set-emails` to fix them.\n');
  process.exit(1);
}

const rl = createInterface({ input: stdin, output: stdout });

// Ctrl-D, Ctrl-C, or a piped input that ran out. Without this the question
// below never settles and the process hangs on a prompt nobody can answer —
// which is what happens the first time somebody pipes answers in and gets the
// count wrong.
const EOF = Symbol('end of input');
let ended = false;
rl.once('close', () => {
  ended = true;
});

function ask(prompt) {
  if (ended) return Promise.resolve(EOF);
  return Promise.race([
    rl.question(prompt),
    new Promise((resolve) => rl.once('close', () => resolve(EOF))),
  ]);
}

/**
 * Ask until the answer is a usable address, or the person gives up.
 * Returns null if they pressed Enter on an empty line, which skips the account,
 * and EOF if the input ended.
 */
async function askAddress(label, userId) {
  for (;;) {
    const raw = await ask(`  ${label} — email: `);
    if (raw === EOF) return EOF;
    const answer = raw.trim();
    if (!answer) return null;
    if (answer.length > 200) {
      console.log('    Too long (200 characters max). Try again.');
      continue;
    }
    if (!looksLikeEmail(answer)) {
      console.log('    That does not look like an email address. Try again.');
      continue;
    }
    const clash = db.userByEmail(answer, userId);
    if (clash) {
      console.log(`    ${clash.username} already uses that address. Each account needs its own.`);
      continue;
    }
    return answer;
  }
}

// Everything set so far is already saved — each address is written as it is
// answered — so stopping early is safe and only leaves the rest undone.
function stopEarly() {
  rl.close();
  console.log('\n\n  Input ended before every account had an address.');
  console.log(`  ${set} saved. The server will still refuse to start — run this again to finish.\n`);
  process.exit(1);
}

let set = 0;
let skipped = 0;

console.log('  Enter an address for each account. Press Enter on its own to skip one.\n');

for (const u of missing) {
  const label = `${u.username}${u.role === db.SUPERADMIN ? ' (super admin)' : ''}`;
  const address = await askAddress(label, u.id);
  if (address === EOF) stopEarly();
  if (!address) {
    skipped++;
    console.log('    Skipped — this account still cannot sign in.\n');
    continue;
  }
  db.setUserEmail(u.id, address);
  set++;
  console.log(`    Saved. ${u.username} signs in with ${address}.\n`);
}

// For a shared address, the oldest account keeps it and the rest are asked for
// one of their own — the oldest is the likeliest to be the person whose address
// it actually is.
for (const group of duplicates) {
  const holders = db
    .listUsers()
    .filter((u) => String(u.email || '').trim().toLowerCase() === group.email)
    .sort((a, b) => a.id - b.id);
  const [keeps, ...rest] = holders;
  if (!rest.length) continue;
  console.log(`  ${group.email} is shared. ${keeps.username} (the oldest account) keeps it.\n`);
  for (const u of rest) {
    const address = await askAddress(u.username, u.id);
    if (address === EOF) stopEarly();
    if (!address) {
      skipped++;
      console.log('    Skipped — this account still cannot sign in.\n');
      continue;
    }
    db.setUserEmail(u.id, address);
    set++;
    console.log(`    Saved. ${u.username} signs in with ${address}.\n`);
  }
}

rl.close();

console.log(`  ${set} address(es) set${skipped ? `, ${skipped} skipped` : ''}.`);
if (skipped) {
  console.log('  The server will still refuse to start. Run this again to finish.\n');
  process.exit(1);
}
console.log('  Start the server as usual — it will tighten the column on the way up.\n');
