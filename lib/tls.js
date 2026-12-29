// Certificate expiry. An expired certificate takes a shop completely offline,
// and unlike a slow page nobody notices it coming — so this is checked as a
// countdown rather than a pass/fail.
import tls from 'node:tls';

// Warn while there is still time to act. Below CRITICAL_DAYS it is reported as
// a failure, because at that point an unattended renewal has already not
// happened and somebody needs to look today.
export const WARN_DAYS = 30;
export const CRITICAL_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;

// The shape of every answer that has no certificate to report on.
const failure = (detail, error) => ({ ok: false, daysLeft: null, validTo: null, issuer: '', subject: '', detail, error });

/**
 * Read the certificate a host actually serves.
 * @returns {Promise<{ok:boolean, daysLeft:number|null, validTo:string|null,
 *                     issuer:string, subject:string, detail:string, error?:string}>}
 */
export function checkCertificate(urlOrHost, { timeoutMs = 15000, now = Date.now() } = {}) {
  let host;
  let port = 443;
  try {
    // Accept a full URL or a bare hostname, so this works from a site row or a
    // hand-typed value.
    const u = /^[a-z]+:\/\//i.test(urlOrHost) ? new URL(urlOrHost) : new URL('https://' + urlOrHost);
    if (u.protocol !== 'https:') {
      return Promise.resolve(failure(`${u.origin} is not served over HTTPS, so it has no certificate to check`, 'not-https'));
    }
    host = u.hostname;
    if (u.port) port = Number(u.port);
  } catch {
    return Promise.resolve(failure(`"${urlOrHost}" is not a usable address`, 'bad-url'));
  }

  return new Promise((resolve) => {
    let settled = false;
    const done = (value) => {
      if (settled) return;
      settled = true;
      try { socket.destroy(); } catch { /* already gone */ }
      resolve(value);
    };

    const socket = tls.connect(
      {
        host,
        port,
        servername: host, // SNI — shared hosting serves the wrong cert without it
        // Report on the certificate even when it is already invalid; refusing to
        // connect would tell us nothing about *why*.
        rejectUnauthorized: false,
        timeout: timeoutMs,
      },
      () => {
        const cert = socket.getPeerCertificate();
        if (!cert || !cert.valid_to) {
          done(failure(`${host} did not present a readable certificate`, 'no-cert'));
          return;
        }
        const validTo = new Date(cert.valid_to);
        const daysLeft = Math.floor((validTo.getTime() - now) / DAY_MS);
        const issuer = (cert.issuer && (cert.issuer.O || cert.issuer.CN)) || '';
        const subject = (cert.subject && cert.subject.CN) || host;
        // `authorized` folds in chain and hostname validation, which a bare
        // expiry number would miss — a valid-but-wrong-host cert still breaks.
        const trusted = socket.authorized;
        const reason = socket.authorizationError ? String(socket.authorizationError) : '';

        let detail;
        if (!trusted) {
          detail = `Certificate for ${subject} is not trusted (${reason || 'chain or hostname mismatch'})`;
        } else if (daysLeft < 0) {
          detail = `Certificate expired ${Math.abs(daysLeft)} day(s) ago (${validTo.toDateString()})`;
        } else if (daysLeft <= CRITICAL_DAYS) {
          detail = `Certificate expires in ${daysLeft} day(s), on ${validTo.toDateString()} — renew now`;
        } else if (daysLeft <= WARN_DAYS) {
          detail = `Certificate expires in ${daysLeft} day(s), on ${validTo.toDateString()}`;
        } else {
          detail = `Certificate valid for another ${daysLeft} day(s), until ${validTo.toDateString()}${issuer ? ` (issued by ${issuer})` : ''}`;
        }

        done({
          ok: trusted && daysLeft > CRITICAL_DAYS,
          daysLeft,
          validTo: validTo.toISOString(),
          issuer,
          subject,
          trusted,
          detail,
        });
      }
    );

    socket.on('timeout', () => done(failure(`Timed out connecting to ${host}:${port} to read its certificate`, 'timeout')));
    socket.on('error', (err) => done(failure(`Could not read the certificate for ${host}: ${err.message}`, 'connect')));
  });
}
