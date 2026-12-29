// How the reset email is addressed, worded and pointed.
//
// The weight here is on where the *link* comes from. A reset link built from
// the request's Host header is the classic reset-poisoning hole: an attacker
// posts a forgot-password request for your address with their own Host, and the
// mail that lands in your inbox carries a link to their server. lib/mailer.js
// takes it from configuration alone, and the test below is what pins that.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import * as db from '../lib/db.js';
import {
  MAIL_FIELDS,
  RESET_TOKEN_TTL_MS,
  appUrl,
  configWarnings,
  diagnosisVerdict,
  explainMailFailure,
  isConfigured,
  lastMailResult,
  mailFrom,
  mailStatus,
  pinnedFields,
  recordMailResult,
  resetLink,
  resetMessage,
  saveMailSettings,
  smtpConfig,
} from '../lib/mailer.js';

// Settings live in the database now, so these need one — a throwaway, opened by
// name rather than through DB_FILE, because lib/db.js reads that variable when
// it is imported and an ESM import runs before any line here could set it.
// Random half, not just the pid: the cleanup cannot unlink the file on
// Windows while the connection holds it, so a recycled pid would hand a later
// run somebody else's leftover database. See the longer note in
// test/notify.test.js, where that collision was found.
const DB = path.join(os.tmpdir(), `site-tester-mailer-${process.pid}-${randomUUID().slice(0, 8)}.db`);
for (const suffix of ['', '-wal', '-shm']) fs.rmSync(DB + suffix, { force: true });
db.openDb(DB);

test.after(() => {
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      fs.rmSync(DB + suffix, { force: true });
    } catch {
      /* temp-directory tidiness, not a test result */
    }
  }
});

// Every test here reads both the environment and the settings table, so each one
// states the whole mail configuration and puts it back — otherwise the order
// they run in decides the answers.
const MAIL_ENV = [
  ...Object.values(MAIL_FIELDS).map((f) => f.env),
  // Not settings of their own, but appUrl() falls back through them.
  'WEB_PORT',
  'PORT',
];

const clearStored = () => {
  for (const { setting } of Object.values(MAIL_FIELDS)) db.setSetting(setting, '');
};

/**
 * Run `fn` with exactly this environment and exactly these stored settings.
 *
 * Rows are seeded with db.setSetting rather than through saveMailSettings,
 * which would refuse any field the environment pins — and "a value was saved
 * before the variable appeared" is precisely the state some of these tests need.
 */
function withConfig({ env = {}, stored = null }, fn) {
  const saved = Object.fromEntries(MAIL_ENV.map((k) => [k, process.env[k]]));
  for (const k of MAIL_ENV) delete process.env[k];
  Object.assign(process.env, env);
  clearStored();
  for (const [field, value] of Object.entries(stored || {})) {
    db.setSetting(MAIL_FIELDS[field].setting, value);
  }
  try {
    return fn();
  } finally {
    for (const k of MAIL_ENV) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    clearStored();
  }
}

// Most tests only care about the environment.
const withEnv = (env, fn) => withConfig({ env }, fn);

test('no server anywhere means no mail, and says so', () => {
  withEnv({}, () => {
    assert.equal(smtpConfig(), null);
    assert.equal(isConfigured(), false);
    assert.match(configWarnings()[0], /No mail server is set up/);
    // One warning only: there is no point telling somebody their from-address is
    // wrong when nothing can send at all.
    assert.equal(configWarnings().length, 1);
  });
});

/* ---------------- Settings table vs environment ---------------- */

test('settings saved in the app are used when nothing is pinned', () => {
  // The normal case, and the whole point of the Settings panel: mail can be set
  // up from a browser, with no shell access and no restart.
  withConfig(
    {
      stored: {
        host: 'smtp.saved.test',
        port: '2525',
        user: 'saved@example.test',
        pass: 'stored-secret',
        from: 'Saved <saved@example.test>',
        appUrl: 'https://saved.example.test',
      },
    },
    () => {
      const cfg = smtpConfig();
      assert.equal(cfg.host, 'smtp.saved.test');
      assert.equal(cfg.port, 2525);
      assert.deepEqual(cfg.auth, { user: 'saved@example.test', pass: 'stored-secret' });
      assert.equal(mailFrom(), 'Saved <saved@example.test>');
      assert.equal(appUrl(), 'https://saved.example.test');
      assert.deepEqual(pinnedFields(), [], 'nothing is pinned');
      assert.deepEqual(configWarnings(), []);
    }
  );
});

test('an environment variable wins over the saved value and locks the field', () => {
  // The pin is the answer to "a super admin could redirect everyone's reset
  // email": a deployment that wants that decision made on the server sets the
  // variable, and the panel stops offering the field at all.
  withConfig(
    {
      env: { SMTP_HOST: 'smtp.pinned.test' },
      stored: { host: 'smtp.saved.test', port: '587', appUrl: 'https://saved.example.test' },
    },
    () => {
      assert.equal(smtpConfig().host, 'smtp.pinned.test');
      assert.deepEqual(pinnedFields(), ['host']);
      // The fields it does not pin are still the panel's.
      assert.equal(appUrl(), 'https://saved.example.test');
    }
  );
});

test('saving cannot overwrite a pinned field, and says which', () => {
  withConfig(
    { env: { SMTP_HOST: 'smtp.pinned.test' }, stored: { host: 'smtp.saved.test' } },
    () => {
      const refused = saveMailSettings({ host: 'smtp.attacker.test', user: 'someone' });
      assert.deepEqual(refused, ['host'], 'refused rather than written');
      assert.equal(smtpConfig().host, 'smtp.pinned.test');
      assert.equal(smtpConfig().auth.user, 'someone', 'the unpinned field still saved');
      // And nothing was written underneath the pin, so unsetting the variable
      // cannot reveal a value somebody slipped past it.
      assert.equal(db.getSetting(MAIL_FIELDS.host.setting), 'smtp.saved.test');
    }
  );
});

test('saving touches only the fields it was given', () => {
  // So the panel can save a changed host without being made to retype a
  // password it was never shown.
  withConfig({ stored: { host: 'smtp.saved.test', pass: 'stored-secret' } }, () => {
    saveMailSettings({ host: 'smtp.moved.test' });
    assert.equal(smtpConfig().host, 'smtp.moved.test');
    assert.equal(db.getSetting(MAIL_FIELDS.pass.setting), 'stored-secret', 'untouched');
  });
});

test('a password keeps the spaces it was given, and is never handed back', () => {
  withConfig({ stored: { host: 'smtp.saved.test', user: 'qa@example.test', pass: '  padded secret  ' } }, () => {
    assert.equal(smtpConfig().auth.pass, '  padded secret  ', 'not trimmed');
    const status = mailStatus();
    assert.equal(status.passwordSet, true);
    // The one thing this payload must never carry. It goes to the mail server
    // and nowhere else.
    assert.ok(!JSON.stringify(status).includes('padded secret'));
    assert.ok(!('pass' in status.settings));
  });
});

test('mailStatus answers the two questions the panel exists for', () => {
  withConfig(
    { stored: { host: 'smtp.saved.test', user: 'qa@example.test', appUrl: 'https://qa.example.test' } },
    () => {
      const status = mailStatus();
      assert.equal(status.configured, true);
      assert.equal(status.effectiveFrom, 'qa@example.test', 'who it comes from, resolved');
      assert.equal(status.effectiveAppUrl, 'https://qa.example.test', 'where links point');
      assert.equal(status.settings.host, 'smtp.saved.test');
    }
  );
});

test('implicit TLS is derived from the port, and overridable', () => {
  // 465 is TLS from the first byte; 587 and 25 open in the clear and upgrade
  // with STARTTLS. Getting this backwards is a connection that hangs rather
  // than one that fails, so it is worth pinning.
  withEnv({ SMTP_HOST: 'smtp.example.com', SMTP_PORT: '465' }, () => {
    assert.equal(smtpConfig().secure, true);
  });
  withEnv({ SMTP_HOST: 'smtp.example.com', SMTP_PORT: '587' }, () => {
    assert.equal(smtpConfig().secure, false);
  });
  withEnv({ SMTP_HOST: 'smtp.example.com' }, () => {
    assert.equal(smtpConfig().port, 587, 'the common default');
    assert.equal(smtpConfig().secure, false);
  });
  // The spellings people actually write in a .env file.
  for (const on of ['1', 'true', 'yes', 'on', 'TRUE']) {
    withEnv({ SMTP_HOST: 'h', SMTP_PORT: '587', SMTP_SECURE: on }, () => {
      assert.equal(smtpConfig().secure, true, on);
    });
  }
  for (const off of ['0', 'false', 'no', 'off']) {
    withEnv({ SMTP_HOST: 'h', SMTP_PORT: '465', SMTP_SECURE: off }, () => {
      assert.equal(smtpConfig().secure, false, off);
    });
  }
});

test('no credentials is a configuration, not a mistake', () => {
  // An unauthenticated relay on an internal network is a normal thing to have.
  withEnv({ SMTP_HOST: 'relay.internal' }, () => {
    assert.equal(smtpConfig().auth, undefined);
  });
  withEnv({ SMTP_HOST: 'relay.internal', SMTP_USER: 'apikey', SMTP_PASS: 'secret' }, () => {
    assert.deepEqual(smtpConfig().auth, { user: 'apikey', pass: 'secret' });
  });
});

test('the sending address falls back to the SMTP user when it is one', () => {
  withEnv({ SMTP_HOST: 'h', MAIL_FROM: 'QA <qa@example.com>', APP_URL: 'https://qa.example.com' }, () => {
    assert.equal(mailFrom(), 'QA <qa@example.com>');
    assert.deepEqual(configWarnings(), [], 'nothing to warn about');
  });
  withEnv({ SMTP_HOST: 'h', SMTP_USER: 'qa@example.com', APP_URL: 'https://qa.example.com' }, () => {
    assert.equal(mailFrom(), 'qa@example.com');
    assert.deepEqual(configWarnings(), []);
  });
  // A username that is not an address leaves us inventing one, which most
  // providers reject — so it warns rather than failing quietly at send time.
  withEnv({ SMTP_HOST: 'smtp.example.com', SMTP_USER: 'apikey', APP_URL: 'https://x.test' }, () => {
    assert.equal(mailFrom(), 'site-tester@smtp.example.com');
    assert.match(configWarnings()[0], /No "from" address is set/);
  });
});

test('the reset link comes from configuration, never from a request', () => {
  withEnv({ SMTP_HOST: 'h', APP_URL: 'https://qa.example.com' }, () => {
    assert.equal(appUrl(), 'https://qa.example.com');
    assert.equal(resetLink('abc'), 'https://qa.example.com/reset-password?token=abc');
  });
  // A trailing slash is somebody's reasonable .env, and must not produce a
  // double slash in the link.
  withEnv({ SMTP_HOST: 'h', APP_URL: 'https://qa.example.com///' }, () => {
    assert.equal(resetLink('abc'), 'https://qa.example.com/reset-password?token=abc');
  });
  // Unset: localhost, and a warning. Visible and fixable, unlike trusting the
  // Host header — which is the whole point.
  withEnv({ SMTP_HOST: 'h', MAIL_FROM: 'a@b.c', PORT: '3000' }, () => {
    assert.equal(appUrl(), 'http://localhost:3000');
    // Names the variable, because the Settings panel does not offer this field.
    assert.match(configWarnings()[0], /No public address is set \(APP_URL\)/);
  });
  withEnv({ SMTP_HOST: 'h', WEB_PORT: '8080' }, () => {
    assert.equal(appUrl(), 'http://localhost:8080');
  });
});

test('a token with URL-significant characters survives the round trip', () => {
  // base64url avoids + and /, but the encoding is the link's job either way —
  // a token that arrives mangled is a person who cannot reset.
  withEnv({ SMTP_HOST: 'h', APP_URL: 'https://x.test' }, () => {
    const token = 'a+b/c=d&e';
    const url = new URL(resetLink(token));
    assert.equal(url.searchParams.get('token'), token);
  });
});

test('the message carries the link in both bodies, and says when it expires', () => {
  const link = 'https://qa.example.com/reset-password?token=tok123';
  const { subject, text, html } = resetMessage({ username: 'jane', link });
  assert.match(subject, /reset/i);
  // Plain text is not an afterthought: some clients show it, and a link the
  // reader cannot see is a support call.
  assert.ok(text.includes(link), 'the plain-text body carries the link');
  assert.ok(html.includes(link), 'the HTML body carries the link');
  assert.ok(text.includes('jane'));
  assert.match(text, /60 minutes/);
  assert.match(html, /60 minutes/);
  // Whoever did not ask for this needs telling that nothing has happened yet.
  assert.match(text, /did not ask/i);
  assert.match(html, /did not ask/i);
  assert.equal(RESET_TOKEN_TTL_MS, 60 * 60 * 1000);
});

test('a longer expiry is said in hours rather than 120 minutes', () => {
  const { text } = resetMessage({ username: 'x', link: 'https://x.test', ttlMs: 3 * 60 * 60 * 1000 });
  assert.match(text, /3 hours/);
});

test('a username cannot inject markup into the HTML body', () => {
  // The username is chosen by whoever created the account, and it lands in an
  // HTML email. validateUsername would refuse this one today, but the escaping
  // is what makes that a second line of defence rather than the only one.
  const { html } = resetMessage({
    username: '<img src=x onerror=alert(1)>',
    link: 'https://x.test/reset-password?token=a"onmouseover="x',
  });
  assert.ok(!html.includes('<img src=x'), 'the tag is escaped');
  assert.ok(html.includes('&lt;img'), 'and still readable');
  assert.ok(!html.includes('onmouseover="x'), 'the link cannot break out of its attribute');
});

/* ---------------- Whether it has actually worked ---------------- */

test('the last send is remembered only for the settings it was made with', () => {
  withConfig({ stored: { host: 'smtp.example.test', port: '587', user: 'qa@example.test' } }, () => {
    db.setSetting('mail_last_result', '');
    assert.equal(lastMailResult(), null, 'nothing sent yet reads as untested, not as working');
    assert.equal(mailStatus().lastResult, null);

    recordMailResult(false, 'Nothing answered');
    assert.deepEqual(
      { ok: lastMailResult().ok, error: lastMailResult().error },
      { ok: false, error: 'Nothing answered' }
    );

    recordMailResult(true);
    assert.equal(lastMailResult().ok, true);
    assert.equal(lastMailResult().error, '');

    // A success on 587 says nothing about 465 — the panel used to carry a
    // verdict across exactly this kind of change.
    db.setSetting(MAIL_FIELDS.port.setting, '465');
    assert.equal(lastMailResult(), null);
    // ...and so does a new password, which is the change that usually fixes it.
    db.setSetting(MAIL_FIELDS.port.setting, '587');
    assert.equal(lastMailResult().ok, true, 'back to the same settings, same result');
    db.setSetting(MAIL_FIELDS.pass.setting, 'a-new-app-password');
    assert.equal(lastMailResult(), null);
  });
});

/* ---------------- Explaining a failure ---------------- */

const timeoutErr = (message) => Object.assign(new Error(message), { code: 'ETIMEDOUT' });
const RAILWAY_ENV = ['RAILWAY_ENVIRONMENT_NAME', 'RAILWAY_ENVIRONMENT', 'RAILWAY_PROJECT_ID'];

function withRailway(on, fn) {
  const saved = Object.fromEntries(RAILWAY_ENV.map((k) => [k, process.env[k]]));
  for (const k of RAILWAY_ENV) delete process.env[k];
  if (on) process.env.RAILWAY_ENVIRONMENT_NAME = 'production';
  try {
    return fn();
  } finally {
    for (const k of RAILWAY_ENV) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

test('a connection that never opened is blamed on the network, not the settings', () => {
  withEnv({ SMTP_HOST: 'smtp.gmail.com', SMTP_PORT: '587' }, () => {
    const plain = withRailway(false, () => explainMailFailure(timeoutErr('Connection timeout')));
    assert.match(plain, /connection never opened/);
    assert.match(plain, /sign-in details were never even tried/);
    assert.match(plain, /Check connection/);
    assert.doesNotMatch(plain, /Railway/);
    // The old wording sent people round the encryption box for this.
    assert.doesNotMatch(plain, /encryption setting/);

    const railway = withRailway(true, () => explainMailFailure(timeoutErr('Connection timeout')));
    assert.match(railway, /runs on Railway/);
    assert.match(railway, /redeployed since the upgrade/);
  });
});

test('connected but never greeted points at the encryption setting', () => {
  withEnv({ SMTP_HOST: 'smtp.gmail.com', SMTP_PORT: '465', SMTP_SECURE: 'off' }, () => {
    const msg = explainMailFailure(timeoutErr('Greeting never received'));
    assert.match(msg, /accepted the connection on port 465 but never greeted/);
    assert.match(msg, /Automatic/);
  });
});

/* ---------------- The connection check's verdict ---------------- */

const probeOf = (address, family, port, outcome) => ({ address, family, port, outcome, ms: 10, detail: '' });
const GMAIL_RESOLVED = { ipv4: ['192.0.2.1'], ipv6: ['2001:db8::1'], error: '' };

test('every address timing out on every port is called a block, and on Railway says what to do', () => {
  const probes = [
    probeOf('192.0.2.1', 4, 587, 'timeout'),
    probeOf('192.0.2.1', 4, 465, 'timeout'),
    probeOf('2001:db8::1', 6, 587, 'unreachable'),
    probeOf('2001:db8::1', 6, 465, 'timeout'),
  ];
  const v = diagnosisVerdict({ host: 'smtp.gmail.com', port: 587, resolved: GMAIL_RESOLVED, probes, railway: true });
  assert.equal(v.ok, false);
  assert.match(v.headline, /Nothing gets through/);
  assert.match(v.detail, /No setting in this panel can change that/);
  assert.match(v.detail, /plans are per workspace/);
  assert.match(v.detail, /redeploy/);

  const elsewhere = diagnosisVerdict({ host: 'smtp.gmail.com', port: 587, resolved: GMAIL_RESOLVED, probes });
  assert.doesNotMatch(elsewhere.detail, /Railway/);
});

test('reaching the server on the saved port clears the network, and IPv6 alone failing is not a problem', () => {
  const v = diagnosisVerdict({
    host: 'smtp.gmail.com',
    port: 587,
    resolved: GMAIL_RESOLVED,
    probes: [probeOf('192.0.2.1', 4, 587, 'answered'), probeOf('2001:db8::1', 6, 587, 'unreachable')],
  });
  assert.equal(v.ok, true);
  assert.match(v.detail, /sign-in details or the from address/);
  assert.match(v.detail, /falls back to IPv4/);
});

test('a server that answers on another port says which port to use', () => {
  const v = diagnosisVerdict({
    host: 'smtp.example.test',
    port: 587,
    resolved: GMAIL_RESOLVED,
    probes: [probeOf('192.0.2.1', 4, 587, 'timeout'), probeOf('192.0.2.1', 4, 465, 'answered')],
  });
  assert.equal(v.ok, false);
  assert.match(v.headline, /answers on port 465, but not on 587/);
  assert.match(v.detail, /Change the port to 465/);
});

test('a name that resolves to nothing is a typo, not a block', () => {
  const v = diagnosisVerdict({
    host: 'smtp.gmial.com',
    port: 587,
    resolved: { ipv4: [], ipv6: [], error: 'ENOTFOUND' },
    probes: [],
  });
  assert.equal(v.ok, false);
  assert.match(v.headline, /No server was found/);
});

test('a failure is recognised by the system code nodemailer leaves in the message', () => {
  // nodemailer overwrites err.code with its own stage label, so the system's code
  // survives only in the text. These explanations used to never fire.
  withEnv({ SMTP_HOST: 'smtp.gmial.com', SMTP_PORT: '587' }, () => {
    const dns = Object.assign(new Error('queryA ENOTFOUND smtp.gmial.com'), { code: 'EDNS' });
    assert.match(explainMailFailure(dns), /No server was found at "smtp.gmial.com"/);
    const refused = Object.assign(new Error('connect ECONNREFUSED 192.0.2.1:587'), { code: 'ESOCKET' });
    assert.match(explainMailFailure(refused), /refused the connection on port 587/);
  });
});
