// Authentication for the backoffice: password hashing, server-side sessions and
// login brute-force protection.
//
// No external dependencies — scrypt and randomBytes come from node:crypto, and
// session identifiers are 256-bit random values looked up in the database, so
// there is nothing in the cookie to forge and no signing secret to manage.
import { scryptSync, randomBytes, timingSafeEqual } from 'node:crypto';

/* ---------------- Passwords ---------------- */

// scrypt cost parameters. N=16384 keeps hashing around 50-100ms on typical
// hardware — slow enough to make offline cracking expensive, fast enough that a
// login doesn't feel sluggish.
const SCRYPT = { N: 16384, r: 8, p: 1, keyLen: 64 };

// Changing this also means updating the "min N" hints in
// web/components/setup/SetupPage.tsx and web/components/dashboard/AccountPanels.tsx,
// which spell the number out for the person typing.
export const PASSWORD_MIN_LENGTH = 6;

// Returned as a self-describing string so the parameters can change later
// without invalidating existing hashes.
export function hashPassword(password) {
  const salt = randomBytes(16);
  const key = scryptSync(password, salt, SCRYPT.keyLen, SCRYPT);
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64'), key.toString('base64')].join('$');
}

export function verifyPassword(password, stored) {
  try {
    const [alg, N, r, p, saltB64, keyB64] = String(stored).split('$');
    if (alg !== 'scrypt') return false;
    const salt = Buffer.from(saltB64, 'base64');
    const expected = Buffer.from(keyB64, 'base64');
    const actual = scryptSync(password, salt, expected.length, { N: +N, r: +r, p: +p });
    // Constant-time — a plain === would leak how much of the hash matched.
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

// Basic strength rules. Deliberately length-first rather than a character-class
// checklist, which pushes people toward "Password1!" and no real entropy.
export function validatePassword(password, username = '') {
  const pw = String(password || '');
  if (pw.length < PASSWORD_MIN_LENGTH) {
    return `Password must be at least ${PASSWORD_MIN_LENGTH} characters`;
  }
  if (pw.length > 200) return 'Password must be at most 200 characters';
  if (username && pw.toLowerCase().includes(String(username).toLowerCase())) {
    return 'Password must not contain your username';
  }
  if (/^(.)\1+$/.test(pw)) return 'Password must not be a single repeated character';
  return null;
}

export function validateUsername(name) {
  const n = String(name || '').trim();
  if (n.length < 3 || n.length > 40) return 'Username must be 3-40 characters';
  if (!/^[a-zA-Z0-9._-]+$/.test(n)) return 'Username may only contain letters, numbers, dot, dash and underscore';
  return null;
}

/* ---------------- Sessions ---------------- */

export const SESSION_COOKIE = 'st_sid';
export const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours, extended on use

export function newSessionId() {
  return randomBytes(32).toString('base64url');
}

// Minimal cookie header parser — avoids pulling in cookie-parser for one value.
export function readCookie(req, name) {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === name) {
      try {
        return decodeURIComponent(part.slice(eq + 1).trim());
      } catch {
        return part.slice(eq + 1).trim();
      }
    }
  }
  return null;
}

// `secure` must be set when the app is reachable over HTTPS, or the session
// cookie will travel in clear text on the first plain-HTTP request.
export function sessionCookie(sid, { secure, maxAgeMs = SESSION_TTL_MS }) {
  const parts = [
    `${SESSION_COOKIE}=${sid}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.floor(maxAgeMs / 1000)}`,
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

export function clearCookie({ secure }) {
  return sessionCookie('', { secure, maxAgeMs: 0 });
}

/* ---------------- Login rate limiting ---------------- */

// Tracked in memory: this is a throttle, not an audit trail, and resetting it on
// restart is acceptable. Counted per IP *and* per username so that neither a
// single noisy address nor a distributed guess at one account gets a free pass.
const WINDOW_MS = 15 * 60 * 1000;
const MAX_ATTEMPTS = 8;
const LOCKOUT_MS = 15 * 60 * 1000;

const attempts = new Map(); // key -> { count, first, lockedUntil }

function bucket(key, now) {
  let b = attempts.get(key);
  if (!b || now - b.first > WINDOW_MS) {
    b = { count: 0, first: now, lockedUntil: 0 };
    attempts.set(key, b);
  }
  return b;
}

/** @returns {{locked: boolean, retryAfterSec: number}} */
export function checkRateLimit(keys, now = Date.now()) {
  let retryAfter = 0;
  for (const key of keys) {
    const b = bucket(key, now);
    if (b.lockedUntil > now) retryAfter = Math.max(retryAfter, Math.ceil((b.lockedUntil - now) / 1000));
  }
  return { locked: retryAfter > 0, retryAfterSec: retryAfter };
}

export function recordFailure(keys, now = Date.now()) {
  for (const key of keys) {
    const b = bucket(key, now);
    b.count++;
    if (b.count >= MAX_ATTEMPTS) b.lockedUntil = now + LOCKOUT_MS;
  }
}

export function clearFailures(keys) {
  for (const key of keys) attempts.delete(key);
}

// Periodically drop expired buckets so a long-running server doesn't accumulate
// one entry per address that ever hit the login page.
export function sweepRateLimit(now = Date.now()) {
  for (const [key, b] of attempts) {
    if (b.lockedUntil <= now && now - b.first > WINDOW_MS) attempts.delete(key);
  }
}

export function rateLimitKeys(ip, username) {
  const keys = [`ip:${ip || 'unknown'}`];
  if (username) keys.push(`user:${String(username).toLowerCase()}`);
  return keys;
}
