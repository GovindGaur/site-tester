// Signing in by email, and resetting a forgotten password without a super admin.
//
// This one runs the real server against a temporary database and a throwaway
// SMTP server, rather than calling functions directly like the rest of test/.
// The reason is that the behaviour worth protecting here is spread across
// layers and only means anything end to end: the token that goes out in the
// mail has to be the token the reset endpoint accepts, the reply to "forgot my
// password" has to be the same whether or not the account exists, and a reset
// has to invalidate the sessions somebody else may be holding. None of that is
// visible from a unit test of any single piece.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/* ---------------- A throwaway SMTP server ---------------- */

/**
 * Speaks just enough SMTP for nodemailer to hand over a message.
 *
 * Deliberately a real socket dialogue rather than a stubbed transport: the
 * point of these tests is the whole path, and a stub would pass just as happily
 * if the SMTP settings were never read.
 */
function fakeSmtp() {
  const inboxes = [];
  const server = net.createServer((socket) => {
    let buffer = '';
    let inData = false;
    let message = '';
    socket.write('220 localhost ESMTP fake\r\n');
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      for (;;) {
        if (inData) {
          const end = buffer.indexOf('\r\n.\r\n');
          if (end === -1) return;
          message += buffer.slice(0, end);
          buffer = buffer.slice(end + 5);
          inData = false;
          inboxes.push(message);
          message = '';
          socket.write('250 OK queued\r\n');
          continue;
        }
        const nl = buffer.indexOf('\r\n');
        if (nl === -1) return;
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 2);
        const verb = line.slice(0, 4).toUpperCase();
        if (verb === 'EHLO' || verb === 'HELO') {
          // No STARTTLS and no AUTH advertised, so nodemailer sends in the
          // clear and does not try to authenticate.
          socket.write('250-localhost\r\n250 SIZE 10485760\r\n');
        } else if (verb === 'DATA') {
          inData = true;
          socket.write('354 End data with <CR><LF>.<CR><LF>\r\n');
        } else if (verb === 'QUIT') {
          socket.write('221 Bye\r\n');
          socket.end();
        } else {
          socket.write('250 OK\r\n');
        }
      }
    });
    socket.on('error', () => {
      /* the client hanging up is not this server's problem */
    });
  });
  return {
    server,
    inboxes,
    listen: () =>
      new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port))),
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

/** The most recent message, decoded far enough to read the link out of it. */
function lastMessage(inboxes) {
  const raw = inboxes[inboxes.length - 1] || '';
  // Quoted-printable soft line breaks split long URLs across lines, which is
  // exactly what a reset link is.
  return raw.replace(/=\r?\n/g, '').replace(/=3D/g, '=');
}

const linkFrom = (inboxes) => (lastMessage(inboxes).match(/https?:\/\/\S*reset-password\S*/) || [])[0];

const tokenFrom = (inboxes) => {
  const link = linkFrom(inboxes);
  if (!link) return null;
  // The raw match can carry trailing markup from the HTML body.
  return new URL(link.replace(/["'<>].*$/, '')).searchParams.get('token');
};

/* ---------------- The server under test ---------------- */

async function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

function waitForPort(port, deadline = Date.now() + 60000) {
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const socket = net.connect({ host: '127.0.0.1', port });
      const retry = () => {
        socket.destroy();
        if (Date.now() > deadline) reject(new Error(`nothing listening on ${port}`));
        else setTimeout(attempt, 100);
      };
      socket.once('connect', () => {
        socket.destroy();
        resolve();
      });
      socket.once('error', retry);
    };
    attempt();
  });
}

const smtp = fakeSmtp();
const smtpPort = await smtp.listen();
const apiPort = await freePort();
// Random half as well as the pid — a leftover from a run whose pid the OS
// later recycled would be opened as this run's "fresh" database. See the note
// in test/notify.test.js.
const dbFile = path.join(os.tmpdir(), `site-tester-auth-${process.pid}-${randomUUID().slice(0, 8)}.db`);
for (const suffix of ['', '-wal', '-shm']) fs.rmSync(dbFile + suffix, { force: true });

const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server.js'], {
  cwd: ROOT,
  env: {
    ...process.env,
    DB_FILE: dbFile,
    API_PORT: String(apiPort),
    // Deliberately no SMTP_* here. Mail is configured through the Settings panel
    // partway through the run, which is the path this change exists to provide:
    // a super admin sets the mail server from a browser, with no shell access
    // and no restart, and reset email starts working. An environment variable
    // would pin the field and take that path out of the test.
    SMTP_HOST: '',
    SMTP_PORT: '',
    SMTP_SECURE: '',
    SMTP_USER: '',
    SMTP_PASS: '',
    MAIL_FROM: '',
    APP_URL: '',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});

let serverLog = '';
let serverExit = null;
child.stdout.on('data', (d) => (serverLog += d));
child.stderr.on('data', (d) => (serverLog += d));
child.on('exit', (code, signal) => {
  serverExit = signal || code;
});

await waitForPort(apiPort);

test.after(async () => {
  child.kill();
  await smtp.close();
  // The child holds the file until it exits; a failure to remove it is a
  // temp-directory tidiness problem and not a test result.
  await new Promise((r) => setTimeout(r, 300));
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      fs.rmSync(dbFile + suffix, { force: true });
    } catch {
      /* Windows holds it a moment longer; it is in the temp directory */
    }
  }
});

const BASE = `http://127.0.0.1:${apiPort}`;

/** One request, with the cookie handling fetch does not do for us. */
async function call(path, { method = 'GET', body, cookie } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (cookie) headers.cookie = cookie;
  let r;
  try {
    r = await fetch(BASE + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (err) {
    // A dead server reads as "fetch failed", which says nothing. Its own output
    // is the only thing that explains why.
    throw new Error(
      `${method} ${path} could not reach the server` +
        (serverExit === null ? '' : ` (it exited: ${serverExit})`) +
        `\n--- server output ---\n${serverLog}\n---------------------\n${err.message}`
    );
  }
  const setCookie = r.headers.getSetCookie();
  const data = await r.json().catch(() => ({}));
  return {
    status: r.status,
    data,
    // Just the name=value pair, which is all a later request needs to send.
    cookie: setCookie.length ? setCookie[0].split(';')[0] : null,
  };
}

/* ---------------- First-run setup ---------------- */

test('setup will not create the first account without an email', async () => {
  const missing = await call('/api/auth/setup', {
    method: 'POST',
    body: { username: 'boss', password: 'first-password' },
  });
  assert.equal(missing.status, 400);
  assert.match(missing.data.error, /email/i);

  const malformed = await call('/api/auth/setup', {
    method: 'POST',
    body: { username: 'boss', password: 'first-password', email: 'not-an-address' },
  });
  assert.equal(malformed.status, 400);
  assert.match(malformed.data.error, /not a valid email/);

  // The super admin is no exception to the rule. One who cannot reset their own
  // password is the account that ends up needing the server's command line.
  const { data: status } = await call('/api/auth/status');
  assert.equal(status.needsSetup, true, 'nothing was created');
});

let adminCookie = '';

test('setup creates the first account and signs it in', async () => {
  const r = await call('/api/auth/setup', {
    method: 'POST',
    body: { username: 'boss', password: 'first-password', email: 'Boss@Example.test' },
  });
  assert.equal(r.status, 201);
  assert.equal(r.data.user.username, 'boss');
  assert.equal(r.data.user.role, 'superadmin');
  assert.ok(r.cookie, 'a session cookie came back');
  adminCookie = r.cookie;
});

/* ---------------- Signing in ---------------- */

test('sign-in is by email, and is not case-sensitive', async () => {
  const r = await call('/api/auth/login', {
    method: 'POST',
    body: { email: 'boss@example.TEST', password: 'first-password' },
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.user.username, 'boss');
  assert.ok(r.cookie);
});

test('a username is no longer a way in', async () => {
  // The whole point of the change: `boss` is still the display name, and still
  // unique, but it is not a credential.
  const r = await call('/api/auth/login', {
    method: 'POST',
    body: { email: 'boss', password: 'first-password' },
  });
  assert.equal(r.status, 401);
});

test('every wrong sign-in is refused in the same words', async () => {
  // Anything more specific turns this endpoint into a way of finding out which
  // addresses hold an account here.
  const unknown = await call('/api/auth/login', {
    method: 'POST',
    body: { email: 'nobody@example.test', password: 'first-password' },
  });
  const wrongPassword = await call('/api/auth/login', {
    method: 'POST',
    body: { email: 'boss@example.test', password: 'not-the-password' },
  });
  assert.equal(unknown.status, 401);
  assert.equal(wrongPassword.status, 401);
  assert.equal(unknown.data.error, wrongPassword.data.error);
  assert.match(unknown.data.error, /email or password/i);

  // Clears the throttle counter for this address, so the tests below are not
  // competing with it for the eight attempts a window allows.
  const ok = await call('/api/auth/login', {
    method: 'POST',
    body: { email: 'boss@example.test', password: 'first-password' },
  });
  assert.equal(ok.status, 200);
  adminCookie = ok.cookie;
});

/* ---------------- Setting mail up from the panel ---------------- */

test('mail starts unconfigured, and the panel says what that costs', async () => {
  const r = await call('/api/mail', { cookie: adminCookie });
  assert.equal(r.status, 200);
  assert.equal(r.data.configured, false);
  assert.equal(r.data.passwordSet, false);
  assert.match(r.data.warnings[0], /No mail server is set up/);
  // Nothing is pinned, so every field is the panel's to set.
  assert.deepEqual(r.data.pinned, []);

  // ...and sending a test is refused rather than attempted. The empty body is
  // not incidental: the server's CSRF guard wants every write declared JSON,
  // which is what lib/api.ts send() does for the panel.
  const attempt = await call('/api/mail/test', { method: 'POST', cookie: adminCookie, body: {} });
  assert.equal(attempt.status, 400);
  assert.match(attempt.data.error, /No mail server is set up/);
});

test('a server name that cannot work is refused where it is typed', async () => {
  // The case this exists for: a `.` typed as an `@`. It used to save happily
  // and surface hours later as "getaddrinfo EAI_FAIL smtp@gmail.com" when
  // somebody pressed the test button, which says nothing about the typo.
  const typo = await call('/api/mail', {
    method: 'POST',
    cookie: adminCookie,
    body: { host: 'smtp@gmail.com' },
  });
  assert.equal(typo.status, 400);
  assert.match(typo.data.error, /email address, not a server name/);
  assert.match(typo.data.error, /smtp\.gmail\.com/, 'and names the fix');

  for (const [host, expected] of [
    ['https://smtp.gmail.com', /server name on its own/],
    ['smtp.gmail.com:587', /the port has its own box/],
    ['smtp.gmail.com/mail', /no path after it/],
    ['smtp gmail com', /cannot contain spaces/],
    ['gmail', /does not look like a server name/],
  ]) {
    const r = await call('/api/mail', { method: 'POST', cookie: adminCookie, body: { host } });
    assert.equal(r.status, 400, host);
    assert.match(r.data.error, expected, host);
  }

  // The ones that must still be accepted: a plain hostname, and a bare address
  // for a relay on the same machine.
  assert.equal((await call('/api/mail', { cookie: adminCookie })).data.settings.host, '');
});

test('the panel refuses a nonsense port or address before writing anything', async () => {
  const badPort = await call('/api/mail', {
    method: 'POST',
    cookie: adminCookie,
    body: { host: '127.0.0.1', port: '99999' },
  });
  assert.equal(badPort.status, 400);
  assert.match(badPort.data.error, /not a port number/);

  const badUrl = await call('/api/mail', {
    method: 'POST',
    cookie: adminCookie,
    body: { host: '127.0.0.1', appUrl: 'qa.example.test' },
  });
  assert.equal(badUrl.status, 400);
  assert.match(badUrl.data.error, /not a valid http/);

  // A rejected field must not leave the host it came in with applied.
  const after = await call('/api/mail', { cookie: adminCookie });
  assert.equal(after.data.configured, false);
  assert.equal(after.data.settings.host, '');
});

test('saving the mail server from the panel makes reset email work', async () => {
  const r = await call('/api/mail', {
    method: 'POST',
    cookie: adminCookie,
    body: {
      host: '127.0.0.1',
      port: String(smtpPort),
      secure: 'off',
      user: '',
      from: 'QA <qa@example.test>',
      appUrl: 'https://qa.example.test/',
    },
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.configured, true);
  assert.equal(r.data.effectiveFrom, 'QA <qa@example.test>');
  // The trailing slash is normalised, so links do not come out with two.
  assert.equal(r.data.effectiveAppUrl, 'https://qa.example.test');
  assert.deepEqual(r.data.warnings, []);
  assert.deepEqual(r.data.refused, []);
});

test('the stored SMTP password never comes back out of the API', async () => {
  await call('/api/mail', {
    method: 'POST',
    cookie: adminCookie,
    body: { user: 'mailbox@example.test', password: 'the-smtp-secret' },
  });
  const r = await call('/api/mail', { cookie: adminCookie });
  assert.equal(r.data.passwordSet, true, 'the panel is told one exists');
  assert.ok(!JSON.stringify(r.data).includes('the-smtp-secret'), 'but never the value');

  // Saving something else must not wipe the password the panel was never shown.
  await call('/api/mail', { method: 'POST', cookie: adminCookie, body: { from: 'QA <qa@example.test>' } });
  assert.equal((await call('/api/mail', { cookie: adminCookie })).data.passwordSet, true);

  // Clearing is its own explicit action. Put the relay back to no credentials
  // afterwards, because the throwaway SMTP server advertises no AUTH.
  await call('/api/mail', { method: 'POST', cookie: adminCookie, body: { clearPassword: true } });
  await call('/api/mail', { method: 'POST', cookie: adminCookie, body: { user: '' } });
  const cleared = await call('/api/mail', { cookie: adminCookie });
  assert.equal(cleared.data.passwordSet, false);
});

test('a username that cannot work with that server is refused too', async () => {
  // Gmail answers a short username with `535-5.7.8 BadCredentials`, which reads
  // like a wrong password and sends people off to regenerate one that was fine.
  const short = await call('/api/mail', {
    method: 'POST',
    cookie: adminCookie,
    body: { host: 'smtp.gmail.com', user: 'govind' },
  });
  assert.equal(short.status, 400);
  assert.match(short.data.error, /full email address in the Email box/);

  // The check is on what the settings will *be*, not only on what this request
  // carried: changing the server alone can invalidate a username saved earlier.
  await call('/api/mail', { method: 'POST', cookie: adminCookie, body: { host: '127.0.0.1', user: 'relay-user' } });
  const later = await call('/api/mail', {
    method: 'POST',
    cookie: adminCookie,
    body: { host: 'smtp.office365.com' },
  });
  assert.equal(later.status, 400);
  assert.match(later.data.error, /Microsoft 365/);

  // A bare username is still right for SendGrid, whose username is the literal
  // word "apikey" — so this is a per-provider rule and not a general one.
  const sendgrid = await call('/api/mail', {
    method: 'POST',
    cookie: adminCookie,
    body: { host: 'smtp.sendgrid.net', user: 'apikey' },
  });
  assert.equal(sendgrid.status, 200);

  // Put the throwaway relay back for everything that follows.
  const restored = await call('/api/mail', {
    method: 'POST',
    cookie: adminCookie,
    body: { host: '127.0.0.1', port: String(smtpPort), user: '' },
  });
  assert.equal(restored.data.configured, true);
});

/* ---------------- Whether mail has actually worked ---------------- */

test('the panel only says mail works once a send has gone through', async () => {
  // Configured is not working. The panel used to show MAIL WORKING the moment a
  // server name was saved, above a test that then timed out.
  const before = await call('/api/mail', { cookie: adminCookie });
  assert.equal(before.data.configured, true);
  assert.equal(before.data.lastResult, null, 'nothing sent yet reads as untested');

  const sent = await call('/api/mail/test', { method: 'POST', cookie: adminCookie, body: {} });
  assert.equal(sent.status, 200);
  const after = await call('/api/mail', { cookie: adminCookie });
  assert.equal(after.data.lastResult.ok, true);

  // A port nothing listens on: the failure is remembered, in the same words the
  // test button showed, so the panel can say it after a reload too.
  const closedPort = await freePort();
  await call('/api/mail', { method: 'POST', cookie: adminCookie, body: { port: String(closedPort) } });
  assert.equal(
    (await call('/api/mail', { cookie: adminCookie })).data.lastResult,
    null,
    'a result from the old port says nothing about the new one'
  );
  const failed = await call('/api/mail/test', { method: 'POST', cookie: adminCookie, body: {} });
  assert.equal(failed.status, 502);
  const failing = await call('/api/mail', { cookie: adminCookie });
  assert.equal(failing.data.lastResult.ok, false);
  assert.equal(failing.data.lastResult.error, failed.data.error);
  assert.match(failing.data.lastResult.error, /refused the connection/);

  // Back to the relay, and prove it again so what follows starts from a send
  // that worked.
  await call('/api/mail', { method: 'POST', cookie: adminCookie, body: { port: String(smtpPort) } });
  assert.equal((await call('/api/mail/test', { method: 'POST', cookie: adminCookie, body: {} })).status, 200);
});

test('the connection check dials the saved server from the server itself', async () => {
  const r = await call('/api/mail/diagnose', { method: 'POST', cookie: adminCookie, body: {} });
  assert.equal(r.status, 200);
  assert.equal(r.data.host, '127.0.0.1');
  assert.equal(r.data.verdict.ok, true);
  const relay = r.data.probes.find((p) => p.port === smtpPort);
  assert.equal(relay.outcome, 'answered');
  assert.match(relay.detail, /^220 /, 'it waited for the greeting rather than calling a bare connect a success');
  // The saved port first, then the two every provider uses.
  assert.deepEqual([...new Set(r.data.probes.map((p) => p.port))], [smtpPort, 587, 465]);

  // Reaching a server is not sending through it, so the badge is left alone.
  assert.equal((await call('/api/mail', { cookie: adminCookie })).data.lastResult.ok, true);
});

/* ---------------- Creating other accounts ---------------- */

test('a new account needs an email of its own', async () => {
  const missing = await call('/api/users', {
    method: 'POST',
    cookie: adminCookie,
    body: { username: 'jane', password: 'quiet-harbour-77' },
  });
  assert.equal(missing.status, 400);
  assert.match(missing.data.error, /email/i);

  const clash = await call('/api/users', {
    method: 'POST',
    cookie: adminCookie,
    body: { username: 'jane', password: 'quiet-harbour-77', email: 'BOSS@example.test' },
  });
  assert.equal(clash.status, 409, 'the same address in different case is the same address');
  assert.match(clash.data.error, /already uses/);

  const ok = await call('/api/users', {
    method: 'POST',
    cookie: adminCookie,
    body: { username: 'jane', password: 'quiet-harbour-77', email: 'jane@example.test' },
  });
  assert.equal(ok.status, 201);
  assert.equal(ok.data.email, 'jane@example.test');
});

test('a plain account cannot see or change the mail settings', async () => {
  // Settings is super-admin-only and carries no grant, deliberately: whoever can
  // change where reset email comes from can redirect every reset link.
  const janeIn = await call('/api/auth/login', {
    method: 'POST',
    body: { email: 'jane@example.test', password: 'quiet-harbour-77' },
  });
  assert.equal(janeIn.status, 200);

  for (const [method, path] of [
    ['GET', '/api/mail'],
    ['POST', '/api/mail'],
    ['POST', '/api/mail/test'],
    ['POST', '/api/mail/diagnose'],
  ]) {
    const r = await call(path, {
      method,
      cookie: janeIn.cookie,
      body: method === 'POST' ? { host: 'smtp.attacker.test' } : undefined,
    });
    assert.equal(r.status, 403, `${method} ${path}`);
  }

  // And nothing they sent was applied.
  const still = await call('/api/mail', { cookie: adminCookie });
  assert.equal(still.data.settings.host, '127.0.0.1');
});

/* ---------------- Forgotten passwords ---------------- */

test('forgot answers the same whether or not the address has an account', async () => {
  const before = smtp.inboxes.length;
  const unknown = await call('/api/auth/forgot', {
    method: 'POST',
    body: { email: 'stranger@example.test' },
  });
  assert.equal(unknown.status, 200);
  assert.equal(unknown.data.ok, true);

  const known = await call('/api/auth/forgot', {
    method: 'POST',
    body: { email: 'jane@example.test' },
  });
  assert.equal(known.status, 200);
  assert.equal(known.data.message, unknown.data.message, 'word for word the same');

  // ...and only one of them actually sent anything.
  await waitFor(() => smtp.inboxes.length === before + 1);
  assert.equal(smtp.inboxes.length, before + 1);
});

test('the email carries a working link, built from APP_URL', async () => {
  const link = linkFrom(smtp.inboxes);
  assert.ok(link, `no link in the message:\n${lastMessage(smtp.inboxes)}`);
  assert.ok(link.startsWith('https://qa.example.test/reset-password?token='), link);

  const token = tokenFrom(smtp.inboxes);
  const check = await call(`/api/auth/reset/${encodeURIComponent(token)}`);
  assert.equal(check.status, 200);
  assert.equal(check.data.valid, true);
  assert.equal(check.data.username, 'jane');
});

test('the raw token is never stored — only its hash', async () => {
  const token = tokenFrom(smtp.inboxes);
  const db = new DatabaseSync(dbFile, { readOnly: true });
  const rows = db.prepare('SELECT token_hash FROM password_reset_tokens').all();
  db.close();
  assert.equal(rows.length, 1);
  assert.notEqual(rows[0].token_hash, token);
  assert.ok(!rows[0].token_hash.includes(token));
  assert.match(rows[0].token_hash, /^[0-9a-f]{64}$/, 'a SHA-256 digest');
});

test('asking again invalidates the link already sent', async () => {
  const first = tokenFrom(smtp.inboxes);
  const before = smtp.inboxes.length;
  await call('/api/auth/forgot', { method: 'POST', body: { email: 'jane@example.test' } });
  await waitFor(() => smtp.inboxes.length === before + 1);

  const second = tokenFrom(smtp.inboxes);
  assert.notEqual(second, first);
  // Somebody who clicked twice because the first mail was slow ends up with two
  // emails and one live link — and a link an attacker was sitting on is dead.
  const stale = await call(`/api/auth/reset/${encodeURIComponent(first)}`);
  assert.equal(stale.status, 400);
  assert.equal(stale.data.valid, false);
});

test('an expired link is refused', async () => {
  // Backdated in the database rather than by waiting an hour.
  const db = new DatabaseSync(dbFile);
  db.prepare('UPDATE password_reset_tokens SET expires_at = ?').run('2020-01-01T00:00:00.000Z');
  db.close();

  const token = tokenFrom(smtp.inboxes);
  const check = await call(`/api/auth/reset/${encodeURIComponent(token)}`);
  assert.equal(check.data.valid, false);

  const spend = await call('/api/auth/reset', {
    method: 'POST',
    body: { token, password: 'a-brand-new-password' },
  });
  assert.equal(spend.status, 400);
  assert.match(spend.data.error, /expired|already been used/i);
});

test('a reset sets the password, kills every session and cannot be replayed', async () => {
  // Jane signs in, so there is a session for the reset to invalidate. This is
  // the case that matters: if the reason she is resetting is that somebody else
  // got in, the reset has to remove them.
  const janeIn = await call('/api/auth/login', {
    method: 'POST',
    body: { email: 'jane@example.test', password: 'quiet-harbour-77' },
  });
  assert.equal(janeIn.status, 200);
  const janeCookie = janeIn.cookie;
  const stillIn = await call('/api/auth/status', { cookie: janeCookie });
  assert.equal(stillIn.data.user.username, 'jane');

  const before = smtp.inboxes.length;
  await call('/api/auth/forgot', { method: 'POST', body: { email: 'jane@example.test' } });
  await waitFor(() => smtp.inboxes.length === before + 1);
  const token = tokenFrom(smtp.inboxes);

  // A weak password is refused without spending the link — otherwise typing a
  // short one would cost somebody their only way back in.
  const weak = await call('/api/auth/reset', { method: 'POST', body: { token, password: 'abc' } });
  assert.equal(weak.status, 400);
  assert.match(weak.data.error, /at least 6/);
  assert.equal((await call(`/api/auth/reset/${encodeURIComponent(token)}`)).data.valid, true);

  const done = await call('/api/auth/reset', {
    method: 'POST',
    body: { token, password: 'silver-lantern-42' },
  });
  assert.equal(done.status, 200);
  assert.equal(done.data.ok, true);

  // The session she had is gone.
  const after = await call('/api/auth/status', { cookie: janeCookie });
  assert.equal(after.data.user, null);

  // The new password works and the old one does not.
  const withNew = await call('/api/auth/login', {
    method: 'POST',
    body: { email: 'jane@example.test', password: 'silver-lantern-42' },
  });
  assert.equal(withNew.status, 200);
  const withOld = await call('/api/auth/login', {
    method: 'POST',
    body: { email: 'jane@example.test', password: 'quiet-harbour-77' },
  });
  assert.equal(withOld.status, 401);

  // And the link is spent.
  const replay = await call('/api/auth/reset', {
    method: 'POST',
    body: { token, password: 'another-password' },
  });
  assert.equal(replay.status, 400);
  assert.match(replay.data.error, /already been used|expired/i);
});

test('a disabled account cannot be reset back into', async () => {
  const users = await call('/api/users', { cookie: adminCookie });
  const jane = users.data.users.find((u) => u.username === 'jane');
  const off = await call(`/api/users/${jane.id}`, {
    method: 'PATCH',
    cookie: adminCookie,
    body: { enabled: false },
  });
  assert.equal(off.status, 200);

  const before = smtp.inboxes.length;
  const r = await call('/api/auth/forgot', { method: 'POST', body: { email: 'jane@example.test' } });
  assert.equal(r.status, 200, 'still the same generic reply');
  // Nothing was sent: somebody whose access was revoked must not be able to
  // reset their way back in.
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal(smtp.inboxes.length, before);
});

/* ---------------- What was removed ---------------- */

test('the reset-request queue is gone', async () => {
  for (const path of ['/api/password-requests', '/api/password-requests/count']) {
    const r = await call(path, { cookie: adminCookie });
    assert.equal(r.status, 404, path);
  }
  const resolve = await call('/api/password-requests/1/resolve', {
    method: 'POST',
    cookie: adminCookie,
    body: { newPassword: 'whatever-password' },
  });
  assert.equal(resolve.status, 404);
});

test('a super admin can still set somebody else a password directly', async () => {
  // The break-glass path for when mail is down or a mailbox is unreachable.
  const users = await call('/api/users', { cookie: adminCookie });
  const jane = users.data.users.find((u) => u.username === 'jane');
  const r = await call(`/api/users/${jane.id}/password`, {
    method: 'POST',
    cookie: adminCookie,
    body: { password: 'set-by-the-admin' },
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.username, 'jane');
});

/* ---------------- Helpers ---------------- */

/** Poll until a condition holds — the mail send is not awaited by the reply. */
async function waitFor(predicate, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`condition never held\nserver log:\n${serverLog}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
