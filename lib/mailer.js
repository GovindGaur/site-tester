// Outbound email.
//
// A handful of messages — the password reset link, a reviewer's sign-in code,
// an @mention, and the settings test — which is why this file makes no attempt
// to be a general mail layer. Run
// alerts still go out by webhook (lib/notify.js): a webhook reaches a team
// channel, and nobody wants a Slack message per broken image as an email.
//
// This is the one place the project takes an outside dependency for something
// it could hand-roll. SMTP is a protocol with a long tail — STARTTLS upgrades,
// four AUTH mechanisms, MIME encoding, per-provider quirks, timeouts that only
// bite under load — and the message it carries here is the one that gets a
// locked-out person back in. A bug in a hand-written client is an account
// nobody can recover, so this leans on nodemailer.
import { createHash } from 'node:crypto';
import dns from 'node:dns';
import net from 'node:net';
import tls from 'node:tls';
import nodemailer from 'nodemailer';
import * as db from './db.js';

// How long an emailed link stays good. Long enough to survive a slow mail
// queue and somebody reading their inbox after lunch; short enough that a link
// sitting in a mailbox backup is not a standing key to the account.
export const RESET_TOKEN_TTL_MS = 60 * 60 * 1000;

/* ---------------- Where the settings come from ----------------
 *
 * Both: a row in the settings table, edited from Administration → Email, and
 * an environment variable that overrides it.
 *
 * The environment *pins* rather than merely defaults — a field set there cannot
 * be edited from the browser, and the panel says so. Same arrangement as
 * FIGMA_TOKEN in lib/figma.js, and for a sharper reason: whoever can change
 * where reset email is sent from can redirect every reset link, so a deployment
 * that wants that decision made on the server can take it off the screen
 * entirely. Left unset — the default, and the normal case — the panel owns it,
 * so setting mail up needs no shell access and no restart.
 */

/** field -> the settings row it lives in and the variable that pins it. */
export const MAIL_FIELDS = {
  host: { setting: 'smtp_host', env: 'SMTP_HOST' },
  port: { setting: 'smtp_port', env: 'SMTP_PORT' },
  secure: { setting: 'smtp_secure', env: 'SMTP_SECURE' },
  user: { setting: 'smtp_user', env: 'SMTP_USER' },
  pass: { setting: 'smtp_pass', env: 'SMTP_PASS' },
  from: { setting: 'mail_from', env: 'MAIL_FROM' },
  appUrl: { setting: 'app_url', env: 'APP_URL' },
};

// A password may legitimately begin or end with a space; nothing else here may.
const KEEP_WHITESPACE = new Set(['pass']);

function read(field) {
  const { setting, env } = MAIL_FIELDS[field];
  const raw = process.env[env];
  const fromEnv = KEEP_WHITESPACE.has(field) ? String(raw ?? '') : String(raw ?? '').trim();
  if (fromEnv) return { value: fromEnv, pinned: true };
  let stored = '';
  try {
    stored = db.getSetting(setting) || '';
  } catch {
    // No database yet — during a migration, or a test that only wants the
    // message builders. Reads as "not configured", which is the safe answer.
  }
  return {
    value: KEEP_WHITESPACE.has(field) ? String(stored) : String(stored).trim(),
    pinned: false,
  };
}

/** The effective value of one field. */
export const mailSetting = (field) => read(field).value;

/** Which fields the environment has taken out of the panel's hands. */
export const pinnedFields = () => Object.keys(MAIL_FIELDS).filter((f) => read(f).pinned);

/**
 * Save what the panel sent. Only the fields present are touched, and a field
 * pinned by the environment is refused rather than written — writing a row
 * nothing would ever read is worse than saying no.
 *
 * @returns the names of any fields that were refused
 */
export function saveMailSettings(patch) {
  const refused = [];
  for (const [field, { setting }] of Object.entries(MAIL_FIELDS)) {
    if (!(field in patch)) continue;
    if (read(field).pinned) {
      refused.push(field);
      continue;
    }
    const value = patch[field];
    db.setSetting(setting, value === null || value === undefined ? '' : String(value));
  }
  return refused;
}

// Accepts the spellings people actually write, from a .env file or a form.
const asFlag = (v) => {
  const s = String(v || '').trim().toLowerCase();
  if (!s) return null;
  return s === '1' || s === 'true' || s === 'yes' || s === 'on';
};

/**
 * The SMTP settings in the shape nodemailer wants, or null when no host is
 * configured — which is how the rest of the app asks "can we send at all?".
 */
export function smtpConfig() {
  const host = mailSetting('host');
  if (!host) return null;

  const port = Number(mailSetting('port')) || 587;
  // `secure` means TLS from the first byte, which is port 465. Ports 587 and 25
  // open in the clear and upgrade via STARTTLS, which nodemailer does by itself
  // when the server advertises it. Derived from the port so the common setups
  // need no extra answer, overridable for the ones that do.
  const secure = asFlag(mailSetting('secure')) ?? port === 465;

  const user = mailSetting('user');
  const pass = mailSetting('pass');

  return {
    host,
    port,
    secure,
    // An unauthenticated relay is a normal thing to have on an internal
    // network, so no credentials is a configuration rather than a mistake.
    auth: user ? { user, pass } : undefined,
    from: mailFrom(host, user),
  };
}

export const isConfigured = () => !!smtpConfig();

// Who the message comes from. Falls back to the SMTP username when it looks
// like an address, because for most hosted providers that is the only address
// they will let you send as anyway.
export function mailFrom(host = mailSetting('host'), user = mailSetting('user')) {
  const explicit = mailSetting('from');
  if (explicit) return explicit;
  if (user.includes('@')) return user;
  return `site-tester@${host || 'localhost'}`;
}

/**
 * The public address of this app, used to build the reset link.
 *
 * Read from configuration and never from the request's Host header. A link
 * built from a header the caller controls is how reset-poisoning works: an
 * attacker posts a forgot-password request for your address with their own
 * Host, and the mail that lands in your inbox carries a link to their server.
 * The cost of taking it from configuration is that an unset value sends
 * localhost links, which is visible and fixable; the cost of the other way is
 * not.
 */
export function appUrl() {
  const configured = mailSetting('appUrl');
  const port = String(process.env.WEB_PORT || process.env.PORT || '3000').trim();
  return (configured || `http://localhost:${port}`).replace(/\/+$/, '');
}

export const resetLink = (token) => `${appUrl()}/reset-password?token=${encodeURIComponent(token)}`;

/**
 * What is wrong with the mail setup, as a list of lines, or an empty array when
 * it is fine. Printed at startup and shown in the panel, so the first anyone
 * hears of a broken reset flow is not a person who cannot log in.
 */
export function configWarnings() {
  const warnings = [];
  if (!isConfigured()) {
    warnings.push(
      'No mail server is set up, so nobody can reset a forgotten password by email. ' +
        'Set one under Administration → Settings.'
    );
    return warnings;
  }
  if (!mailSetting('from') && !mailSetting('user').includes('@')) {
    warnings.push(
      `No "from" address is set — reset emails will be sent as ${mailFrom()}, which most providers reject.`
    );
  }
  if (!mailSetting('appUrl')) {
    // Names the variable, because the Settings panel deliberately does not offer
    // this field — it is the mail server and nothing else — so "set it" has to
    // say where.
    warnings.push(
      `No public address is set (APP_URL) — reset links will point at ${appUrl()}, which only works on this machine.`
    );
  }
  return warnings;
}

/* ---------------- Whether it has actually worked ----------------
 *
 * "Configured" only means a server name is saved. The panel used to show that
 * as MAIL WORKING, and on a host that drops outgoing mail traffic it said so
 * right above a test that timed out. So the outcome of the last real send is
 * kept — the test button, a reset link, a reviewer's code, anything — and the
 * panel shows that instead.
 *
 * Tied to the settings it was obtained with. A success against the old port
 * says nothing about the new one, so changing any field makes the result read
 * as "not tested" rather than carrying a stale verdict forward.
 */

const LAST_RESULT_SETTING = 'mail_last_result';

// Which settings a result belongs to. The password is part of it, hashed —
// a new App Password is exactly the change that turns a failure into a success.
function settingsKey() {
  const cfg = smtpConfig();
  if (!cfg) return '';
  const parts = [cfg.host, cfg.port, cfg.secure, cfg.auth?.user || '', cfg.auth?.pass || '', cfg.from];
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 16);
}

export function recordMailResult(ok, error = '') {
  try {
    db.setSetting(
      LAST_RESULT_SETTING,
      JSON.stringify({ ok: !!ok, at: new Date().toISOString(), error: ok ? '' : String(error), key: settingsKey() })
    );
  } catch {
    // No database — a test of the message builders. Nothing to remember it in.
  }
}

/** The last send with the current settings, or null when there has not been one. */
export function lastMailResult() {
  let saved = null;
  try {
    saved = JSON.parse(db.getSetting(LAST_RESULT_SETTING) || 'null');
  } catch {
    return null;
  }
  if (!saved || !saved.key || saved.key !== settingsKey()) return null;
  return { ok: !!saved.ok, at: saved.at, error: saved.error || '' };
}

/** Everything the Email panel draws, with the password reduced to a yes/no. */
export function mailStatus() {
  const pinned = pinnedFields();
  return {
    configured: isConfigured(),
    // null until something has been sent with these settings.
    lastResult: lastMailResult(),
    settings: {
      host: mailSetting('host'),
      port: mailSetting('port'),
      secure: mailSetting('secure'),
      user: mailSetting('user'),
      from: mailSetting('from'),
      appUrl: mailSetting('appUrl'),
    },
    // Never the value. It goes to the SMTP server and to nowhere else — and
    // unlike a password we check, this one has to be replayable, so it is
    // stored as given and simply never sent back.
    passwordSet: !!mailSetting('pass'),
    // Where a reset link would point and who it would come from, resolved —
    // the two questions the panel exists to answer.
    effectiveFrom: isConfigured() ? mailFrom() : null,
    effectiveAppUrl: appUrl(),
    pinned,
    warnings: configWarnings(),
  };
}

/* ---------------- Sending ---------------- */

// Built once and reused: nodemailer pools connections, and rebuilding it per
// message means a fresh TCP and TLS handshake for every send.
let transporter = null;
let transporterKey = '';

function transport() {
  // A transport installed for a test is never rebuilt — the key below would not
  // match it, and rebuilding would silently replace it with a real one that
  // tries to dial an SMTP server.
  if (transporterKey === 'testing') return transporter;
  const cfg = smtpConfig();
  if (!cfg) return null;
  // Keyed on the settings so a test that swaps the environment mid-process gets
  // a transport that matches it rather than the previous one.
  const key = JSON.stringify(cfg);
  if (!transporter || transporterKey !== key) {
    transporter = nodemailer.createTransport({
      host: cfg.host,
      port: cfg.port,
      secure: cfg.secure,
      auth: cfg.auth,
      // A reset is sent while somebody waits on a spinner, so failing takes
      // priority over retrying forever.
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 20000,
    });
    transporterKey = key;
  }
  return transporter;
}

// Test seam: swaps in a fake transport so messages can be captured without an
// SMTP server. The current tests use a local fake SMTP socket instead.
export function setTransportForTesting(fake) {
  transporter = fake;
  transporterKey = fake ? 'testing' : '';
}

const NO_SMTP = 'No SMTP server is configured (set SMTP_HOST)';

export async function sendMail({ to, subject, text, html }) {
  const cfg = smtpConfig();
  const t = transport();
  if (!t) throw new Error(NO_SMTP);
  try {
    const info = await t.sendMail({ from: (cfg && cfg.from) || mailFrom(), to, subject, text, html });
    recordMailResult(true);
    return info;
  } catch (err) {
    recordMailResult(false, explainMailFailure(err));
    throw err;
  }
}

// Does the configured server actually accept us? Used by the "send test email"
// action so a super admin can find out now rather than during an outage.
export async function verifyMail() {
  const t = transport();
  if (!t) throw new Error(NO_SMTP);
  try {
    await t.verify();
  } catch (err) {
    recordMailResult(false, explainMailFailure(err));
    throw err;
  }
  return true;
}

// Railway sets these in every deployment. Named because its SMTP block is the
// one failure here that no setting in the panel can fix, and the generic
// "a firewall may be blocking it" sent people round the port and encryption
// boxes for an afternoon.
const onRailway = () =>
  !!(process.env.RAILWAY_ENVIRONMENT_NAME || process.env.RAILWAY_ENVIRONMENT || process.env.RAILWAY_PROJECT_ID);

/**
 * A failed send, in words somebody can act on.
 *
 * The raw text is kept on the end, because it is sometimes the only thing that
 * identifies an unusual failure — but it goes after the sentence rather than
 * instead of it. "getaddrinfo EAI_FAIL smtp@gmail.com" told the person nothing
 * about the `.` they had typed as an `@`.
 */
export function explainMailFailure(err) {
  const cfg = smtpConfig() || {};
  const raw = (err && err.message) || String(err);
  const code = err && err.code;
  // nodemailer replaces the system's code with its own stage label — ESOCKET,
  // EDNS — and leaves the original only in the message ("connect ECONNREFUSED
  // 127.0.0.1:2525"). Matching the code alone meant these two explanations
  // never fired for a real send, so either place counts.
  const says = (c) => code === c || new RegExp(`\\b${c}\\b`).test(raw);

  if (code === 'EDNS' || says('EAI_FAIL') || says('ENOTFOUND') || says('EAI_AGAIN')) {
    return `No server was found at "${cfg.host}". Check the server name — for Gmail it is smtp.gmail.com.`;
  }
  if (says('ECONNREFUSED')) {
    return `"${cfg.host}" refused the connection on port ${cfg.port}. Check the port — most providers use 587.`;
  }
  // nodemailer's own wording for "the TCP connection never opened" — every
  // address tried, nothing came back. That is the network, not the settings:
  // a wrong password or encryption setting fails later and differently.
  if (code === 'ETIMEDOUT' && /connection timeout/i.test(raw)) {
    return (
      `Nothing answered from "${cfg.host}" on port ${cfg.port} — the connection never opened, so the ` +
      `sign-in details were never even tried. ` +
      (onRailway()
        ? 'This server runs on Railway, which blocks outgoing mail ports unless the workspace that owns ' +
          'this project is on Pro and the service has been redeployed since the upgrade. '
        : 'The hosting provider or a firewall is dropping outgoing mail traffic. ') +
      `Press "Check connection" to see which addresses and ports get through. (${raw})`
    );
  }
  // Connected, but the server never said hello — on 465 that is almost always
  // TLS switched off, so the client is waiting in the clear for a greeting the
  // server will only send once TLS is up.
  if (code === 'ETIMEDOUT' && /greeting/i.test(raw)) {
    return (
      `"${cfg.host}" accepted the connection on port ${cfg.port} but never greeted. ` +
      `The encryption setting probably does not match the port — leave it on Automatic. (${raw})`
    );
  }
  if (code === 'ETIMEDOUT' || code === 'ESOCKET' || code === 'ECONNRESET') {
    return (
      `Could not hold a connection to "${cfg.host}" on port ${cfg.port}. ` +
      `A firewall may be blocking it, or the encryption setting may not match the port. (${raw})`
    );
  }
  // 535 is "bad credentials" across every provider; Gmail in particular refuses
  // an account password outright and wants an App Password.
  if (err && (err.responseCode === 535 || /invalid login|not accepted|authentication failed/i.test(raw))) {
    const gmail = /gmail|google/i.test(cfg.host || '');
    return (
      `${cfg.host} rejected those sign-in details.` +
      (gmail
        ? ' For Gmail the Email box must hold the full address, and the password must be an App Password rather than your account password.'
        : ' Check the email address and password.') +
      ` (${raw})`
    );
  }
  if (err && (err.responseCode === 553 || err.responseCode === 550)) {
    return `The mail server would not send as "${cfg.from}". Most providers only accept an address you have verified with them. (${raw})`;
  }
  return `The mail server refused it: ${raw}`;
}

/* ---------------- Can this machine reach the mail server at all? ----------------
 *
 * The test email answers "does sending work". When it does not and the reason
 * is a timeout, the next question is where the traffic stops — and that is a
 * question about the network this process runs on, which nobody can answer from
 * their own laptop. So the server dials every address the mail host resolves to,
 * on the saved port and on 587 and 465, and says what came back from each.
 *
 * Deliberately below SMTP: it waits for the 220 greeting and hangs up. No
 * credentials go anywhere, and nothing is recorded as a send result — reaching
 * the server is not the same as being allowed to send through it.
 */

const PROBE_TIMEOUT_MS = 8000;
// Per family. smtp.gmail.com resolves to one of each today; a provider handing
// out eight would otherwise mean dozens of sockets for one button press.
const PROBE_ADDRESSES_PER_FAMILY = 2;

async function resolveFamily(host, family) {
  try {
    const found = await (family === 4 ? dns.promises.resolve4(host) : dns.promises.resolve6(host));
    return { addresses: found.slice(0, PROBE_ADDRESSES_PER_FAMILY), error: '' };
  } catch (err) {
    // No record of that family is an answer, not a failure.
    if (err && (err.code === 'ENODATA' || err.code === 'ENOTFOUND')) return { addresses: [], error: '' };
    return { addresses: [], error: err.code || err.message };
  }
}

/** What the host resolves to, by family. Falls back to the system resolver for names DNS does not know (localhost, a hosts-file entry). */
async function resolveForProbe(host) {
  if (net.isIP(host)) {
    return { ipv4: net.isIPv4(host) ? [host] : [], ipv6: net.isIPv6(host) ? [host] : [], error: '' };
  }
  const [v4, v6] = await Promise.all([resolveFamily(host, 4), resolveFamily(host, 6)]);
  let ipv4 = v4.addresses;
  let ipv6 = v6.addresses;
  let error = '';
  if (!ipv4.length && !ipv6.length) {
    try {
      const found = await dns.promises.lookup(host, { all: true });
      ipv4 = found.filter((a) => a.family === 4).map((a) => a.address).slice(0, PROBE_ADDRESSES_PER_FAMILY);
      ipv6 = found.filter((a) => a.family === 6).map((a) => a.address).slice(0, PROBE_ADDRESSES_PER_FAMILY);
    } catch (err) {
      error = (err && err.code) || v4.error || v6.error || 'not found';
    }
  }
  return { ipv4, ipv6, error };
}

/**
 * One address, one port: does an SMTP server say hello?
 *
 * Port 465 is TLS from the first byte, so it is dialled with TLS — dialling it
 * in the clear would read as "connected, never greeted" on a perfectly healthy
 * server.
 *
 * @returns {{ address, family, port, outcome, ms, detail }} where outcome is
 *   'answered' (a 220 greeting), 'silent' (connected, never greeted),
 *   'unexpected' (greeted with something other than 220), 'timeout' (the
 *   connection never opened), 'refused', 'unreachable', 'tls-failed' or 'error'.
 */
function probe({ address, family, port, servername, timeoutMs = PROBE_TIMEOUT_MS }) {
  return new Promise((resolve) => {
    const started = Date.now();
    const tlsFirst = port === 465;
    let connected = false;
    let done = false;
    let buffer = '';
    let socket = null;

    const finish = (outcome, detail = '') => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (socket) {
        socket.on('error', () => {});
        socket.destroy();
      }
      resolve({ address, family, port, outcome, ms: Date.now() - started, detail: String(detail).slice(0, 160) });
    };
    const timer = setTimeout(() => finish(connected ? 'silent' : 'timeout'), timeoutMs);

    const options = { host: address, port, family };
    try {
      socket = tlsFirst
        ? tls.connect({ ...options, servername: servername && !net.isIP(servername) ? servername : undefined })
        : net.connect(options);
    } catch (err) {
      finish('error', err.message);
      return;
    }
    socket.once('connect', () => (connected = true));
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      const nl = buffer.indexOf('\n');
      if (nl === -1 && buffer.length < 512) return;
      const line = (nl === -1 ? buffer : buffer.slice(0, nl)).trim();
      finish(/^220[ -]/.test(line) ? 'answered' : 'unexpected', line);
    });
    socket.on('error', (err) => {
      const code = err && err.code;
      if (code === 'ECONNREFUSED') finish('refused', code);
      else if (code === 'ENETUNREACH' || code === 'EHOSTUNREACH' || code === 'EADDRNOTAVAIL') finish('unreachable', code);
      else if (code === 'ETIMEDOUT') finish('timeout', code);
      else if (tlsFirst && connected) finish('tls-failed', err.message);
      else finish('error', (code ? code + ': ' : '') + (err && err.message));
    });
    socket.on('close', () => finish(connected ? 'silent' : 'error', 'closed'));
  });
}

/**
 * What a set of probe results means, in words. Separate from the dialling so the
 * reasoning can be tested without a network that misbehaves on cue.
 */
export function diagnosisVerdict({ host, port, resolved, probes, railway = false }) {
  if (!probes.length) {
    return {
      ok: false,
      headline: `No server was found at "${host}".`,
      detail: `The name did not resolve to any address${resolved.error ? ` (${resolved.error})` : ''}. Check the server name — for Gmail it is smtp.gmail.com.`,
    };
  }

  const answered = (p) => p.outcome === 'answered';
  const onPort = probes.filter((p) => p.port === port);
  const ipv6Note =
    probes.some((p) => p.family === 6) && !probes.some((p) => p.family === 6 && answered(p)) && probes.some(answered)
      ? ' IPv6 does not get through from this server, but that is harmless: sending falls back to IPv4 by itself.'
      : '';

  if (onPort.some(answered)) {
    return {
      ok: true,
      headline: `"${host}" answers on port ${port}.`,
      detail:
        'The network is fine. If the test email still fails, the problem is the sign-in details or the from address, ' +
        'and the test email’s error says which.' +
        ipv6Note,
    };
  }

  const otherPort = probes.find(answered);
  if (otherPort) {
    return {
      ok: false,
      headline: `"${host}" answers on port ${otherPort.port}, but not on ${port}.`,
      detail: `Change the port to ${otherPort.port} and leave Encryption on Automatic.` + ipv6Note,
    };
  }

  if (probes.every((p) => p.outcome === 'timeout' || p.outcome === 'unreachable')) {
    return {
      ok: false,
      headline: `Nothing gets through to "${host}" on any mail port.`,
      detail:
        'Every address timed out on every port, so traffic is being dropped between this server and the mail ' +
        'server. No setting in this panel can change that. ' +
        (railway
          ? 'This server runs on Railway, and this is what its block on outgoing mail looks like. Check that the ' +
            'project belongs to the workspace on the Pro plan (plans are per workspace), redeploy the service so ' +
            'it picks the plan up, and run this check again. If it still fails, send Railway support this result.'
          : 'Ask whoever runs the hosting whether outgoing ports 587 and 465 are blocked.'),
    };
  }

  if (probes.every((p) => p.outcome === 'refused')) {
    return {
      ok: false,
      headline: `"${host}" refused every mail port.`,
      detail: 'The machine is reachable but is not accepting mail connections. Check the server name.',
    };
  }

  return {
    ok: false,
    headline: `"${host}" did not answer properly on any port.`,
    detail: 'The table below says what happened on each one.',
  };
}

/** Dial the saved mail server from here and say what came back. */
export async function diagnoseMailConnection({ timeoutMs = PROBE_TIMEOUT_MS } = {}) {
  const cfg = smtpConfig();
  if (!cfg) throw new Error(NO_SMTP);
  const started = Date.now();
  const resolved = await resolveForProbe(cfg.host);
  const ports = [...new Set([cfg.port, 587, 465])];
  const targets = [
    ...resolved.ipv4.map((address) => ({ address, family: 4 })),
    ...resolved.ipv6.map((address) => ({ address, family: 6 })),
  ];
  const probes = await Promise.all(
    targets.flatMap((t) => ports.map((port) => probe({ ...t, port, servername: cfg.host, timeoutMs })))
  );
  const railway = onRailway();
  return {
    host: cfg.host,
    port: cfg.port,
    railway,
    resolved,
    probes,
    verdict: diagnosisVerdict({ host: cfg.host, port: cfg.port, resolved, probes, railway }),
    ms: Date.now() - started,
  };
}

/* ---------------- The reset message ---------------- */

const escapeHtml = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/**
 * The reset email's subject and both bodies, separated from sending so a test
 * can assert on the wording and the link without a mail server.
 *
 * Plain text is not an afterthought here: some clients show it, and a link in
 * an email that the reader cannot see is a support call.
 */
export function resetMessage({ username, link, ttlMs = RESET_TOKEN_TTL_MS }) {
  const minutes = Math.round(ttlMs / 60000);
  const expiry = minutes >= 120 ? `${Math.round(minutes / 60)} hours` : `${minutes} minutes`;
  const subject = 'Reset your Site Tester password';

  const text = [
    `Hello ${username},`,
    '',
    'Someone asked to reset the password for your Site Tester account.',
    'Open this link to choose a new one:',
    '',
    link,
    '',
    `The link expires in ${expiry} and can only be used once.`,
    '',
    "If you did not ask for this, you can ignore this email — your password has not changed.",
  ].join('\n');

  const html = `
    <div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;font-size:15px;line-height:1.6;color:#1a1a1a;max-width:520px">
      <p>Hello ${escapeHtml(username)},</p>
      <p>Someone asked to reset the password for your Site Tester account.</p>
      <p style="margin:24px 0">
        <a href="${escapeHtml(link)}"
           style="background:#bfa660;color:#fff;text-decoration:none;padding:12px 20px;border-radius:6px;display:inline-block;font-weight:600">
          Choose a new password
        </a>
      </p>
      <p style="color:#666;font-size:13px">
        Or paste this into your browser:<br>
        <a href="${escapeHtml(link)}" style="color:#8a7434;word-break:break-all">${escapeHtml(link)}</a>
      </p>
      <p style="color:#666;font-size:13px">The link expires in ${expiry} and can only be used once.</p>
      <p style="color:#666;font-size:13px">
        If you did not ask for this, you can ignore this email — your password has not changed.
      </p>
    </div>`.trim();

  return { subject, text, html };
}

export async function sendResetEmail({ to, username, link, ttlMs = RESET_TOKEN_TTL_MS }) {
  const { subject, text, html } = resetMessage({ username, link, ttlMs });
  return sendMail({ to, subject, text, html });
}

/* ---------------- The reviewer's code ---------------- */

/**
 * The one-time code that proves a reviewer reads the address they typed. See
 * lib/reviewers.js for why this is a code and not a link: the reviewer is
 * mid-way through a dialog on the review page, and a link would take them to a
 * second tab and lose the page — and the scroll position — they were commenting
 * on.
 *
 * The code goes in the subject line as well as the body. Most people read it off
 * the notification without opening the message, and the ones who do open it
 * should not have to hunt.
 *
 * `reviewTitle` names what the code is *for*. A bare six digits from a service
 * nobody recognises reads as phishing, and the reviewer was sent this link by
 * somebody they know — naming the review is what connects the two.
 */
export function reviewerCodeMessage({ code, reviewTitle = '', ttlMs = 10 * 60 * 1000 }) {
  const minutes = Math.max(1, Math.round(ttlMs / 60000));
  const what = String(reviewTitle || '').trim();
  const forWhat = what ? ` for “${what}”` : '';
  const subject = `${code} is your feedback code${what ? ` for ${what}` : ''}`;

  const text = [
    `Your code is ${code}`,
    '',
    `Enter it on the review page${forWhat} to start leaving feedback.`,
    '',
    `The code expires in ${minutes} minutes and can only be used once.`,
    '',
    'If you did not ask for this, you can ignore this email — nothing has been shared with anyone.',
  ].join('\n');

  const html = `
    <div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;font-size:15px;line-height:1.6;color:#1a1a1a;max-width:520px">
      <p>Enter this code on the review page${escapeHtml(forWhat)} to start leaving feedback:</p>
      <p style="margin:24px 0;font-size:34px;font-weight:700;letter-spacing:8px;color:#1a1a1a">
        ${escapeHtml(code)}
      </p>
      <p style="color:#666;font-size:13px">The code expires in ${minutes} minutes and can only be used once.</p>
      <p style="color:#666;font-size:13px">
        If you did not ask for this, you can ignore this email — nothing has been shared with anyone.
      </p>
    </div>`.trim();

  return { subject, text, html };
}

export async function sendReviewerCode({ to, code, reviewTitle, ttlMs }) {
  const { subject, text, html } = reviewerCodeMessage({ code, reviewTitle, ttlMs });
  return sendMail({ to, subject, text, html });
}

/* ---------------- Being mentioned ---------------- */

const MENTION_QUOTE = 400;

/**
 * "Priya mentioned you on the Homepage review."
 *
 * Carries the comment itself, quoted, rather than only a link. Most of these
 * arrive on a phone, and the question the reader has is "do I need to open
 * this now?" — a subject line and a button cannot answer it, and the quote
 * usually can. Trimmed, because a reviewer listing fifteen things is not an
 * email.
 *
 * The link is to the review, not to the comment: a review page is a whole site
 * at a chosen width with the comment list over it, and there is no narrower
 * thing to open. The page opens the list itself.
 */
export function mentionMessage({ mentioner, reviewTitle = '', body = '', link, page = '' }) {
  const who = String(mentioner || 'Someone').trim() || 'Someone';
  const what = String(reviewTitle || '').trim();
  const on = what ? ` on “${what}”` : '';
  const subject = `${who} mentioned you${what ? ` on ${what}` : ' in a review'}`;

  const quote = String(body || '').trim().slice(0, MENTION_QUOTE);
  const clipped = String(body || '').trim().length > MENTION_QUOTE;
  const where = String(page || '').trim();

  const text = [
    `${who} mentioned you${on}.`,
    where ? `Page: ${where}` : null,
    '',
    quote ? quote + (clipped ? '…' : '') : null,
    quote ? '' : null,
    'Open the review to reply:',
    '',
    link,
    '',
    'You are getting this because somebody typed your name into a comment.',
  ]
    .filter((l) => l !== null)
    .join('\n');

  const html = `
    <div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;font-size:15px;line-height:1.6;color:#1a1a1a;max-width:520px">
      <p><strong>${escapeHtml(who)}</strong> mentioned you${escapeHtml(on)}.</p>
      ${where ? `<p style="color:#666;font-size:13px">Page: <code>${escapeHtml(where)}</code></p>` : ''}
      ${
        quote
          ? `<blockquote style="margin:18px 0;padding:10px 14px;border-left:3px solid #bfa660;background:#faf8f3;white-space:pre-wrap">${escapeHtml(quote)}${clipped ? '…' : ''}</blockquote>`
          : ''
      }
      <p style="margin:24px 0">
        <a href="${escapeHtml(link)}"
           style="background:#bfa660;color:#fff;text-decoration:none;padding:12px 20px;border-radius:6px;display:inline-block;font-weight:600">
          Open the review
        </a>
      </p>
      <p style="color:#666;font-size:13px">
        Or paste this into your browser:<br>
        <a href="${escapeHtml(link)}" style="color:#8a7434;word-break:break-all">${escapeHtml(link)}</a>
      </p>
      <p style="color:#666;font-size:13px">
        You are getting this because somebody typed your name into a comment.
      </p>
    </div>`.trim();

  return { subject, text, html };
}

export async function sendMentionEmail({ to, mentioner, reviewTitle, body, link, page }) {
  const { subject, text, html } = mentionMessage({ mentioner, reviewTitle, body, link, page });
  return sendMail({ to, subject, text, html });
}

// Proof that mail works, for the button in the app.
export async function sendTestEmail(to) {
  return sendMail({
    to,
    subject: 'Site Tester mail test',
    text: `This is a test message from Site Tester.\n\nIf it reached you, password reset emails will too.\n\nReset links will point at ${appUrl()}.`,
    html: `<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;font-size:15px;line-height:1.6">
      <p>This is a test message from Site Tester.</p>
      <p>If it reached you, password reset emails will too.</p>
      <p style="color:#666;font-size:13px">Reset links will point at <code>${escapeHtml(appUrl())}</code>.</p>
    </div>`,
  });
}
