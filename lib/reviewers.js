// Proving that a reviewer owns the address they typed.
//
// A review link is handed to somebody outside the company and has no account
// behind it, so until now a comment was attributed to whatever was typed into a
// box. That is fine for a name — a name is a label on a thread — but not for an
// address, which is how somebody is chased about the feedback three weeks later.
// A mistyped one is a comment nobody can follow up, and an invented one is a
// comment nobody can attribute.
//
// The approach is deliberately not "detect a fake address". Format checks,
// disposable-domain blocklists and MX lookups all guess, need maintaining, and
// are wrong in both directions — they reject real company mailboxes and admit
// throwaways registered this morning. Mailing a code and asking for it back does
// not guess: the address either received it or it did not.
//
// Everything here is pure except the two settings readers at the bottom, so the
// security-relevant decisions — how long a code lives, how many guesses it takes,
// what a token looks like — are testable without a database or a mail server.
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'crypto';
import * as db from './db.js';
import { isConfigured as mailConfigured } from './mailer.js';
import { takeFixedWindow } from './ratelimit.js';

/* ---------------- Codes ---------------- */

export const CODE_LENGTH = 6;

// Long enough to survive a slow mail queue and somebody switching to their mail
// app; short enough that a code sitting in an inbox overnight is not a standing
// key. Ten minutes is also what every other service does, which matters: a
// reviewer who has seen one of these before knows roughly how long they have.
export const CODE_TTL_MS = 10 * 60 * 1000;

// Six digits is a million values, so guessing has to be capped rather than made
// expensive. Five is enough for a fat-fingered entry and two re-reads of the
// email, and stops a script well inside one code's lifetime.
export const MAX_CODE_ATTEMPTS = 5;

// Six digits, leading zeros kept. randomInt is uniform over the range — the
// obvious randomBytes-and-modulo is not, and a code space with a bias is a code
// space with favourites.
export function newCode() {
  return String(randomInt(0, 10 ** CODE_LENGTH)).padStart(CODE_LENGTH, '0');
}

// Shape check before a database query, so an obviously wrong entry is refused
// without spending an attempt on it.
export function looksLikeCode(value) {
  return typeof value === 'string' && new RegExp(`^\\d{${CODE_LENGTH}}$`).test(value.trim());
}

// The code is stored hashed, and bound to the address it was sent to so a row
// cannot be replayed against a different one.
//
// Worth being honest about what this buys: six digits is a million values, so
// anybody holding the database can recover a live code by brute force in no
// time. What actually protects it is the ten-minute window and the five-attempt
// cap. The hash is here so that a database dump, a backup, or a stray log line
// does not put working codes in plain sight — not because it makes the code
// hard to recover for somebody who is trying.
export const hashCode = (email, code) =>
  createHash('sha256').update(`${String(email).toLowerCase()}:${String(code)}`).digest('hex');

// Constant-time compare of the two hashes, so a near-miss cannot be narrowed
// down by timing. Both sides are fixed-length hex, so a length mismatch only
// happens for a malformed stored value.
export function codeMatches(email, presented, storedHash) {
  const a = Buffer.from(hashCode(email, presented), 'utf8');
  const b = Buffer.from(String(storedHash || ''), 'utf8');
  if (a.length !== b.length || a.length === 0) return false;
  return timingSafeEqual(a, b);
}

/* ---------------- Sessions ---------------- */

export const TOKEN_PREFIX = 'rvr_';

// 24 bytes = 192 bits, URL-safe, and — unlike the review token in
// lib/reviews.js — stored only as a hash. A review token has to be shown again
// after it is created, which a hash cannot do; this one is minted once, handed
// to one browser, and never needs to be displayed, so there is no reason for the
// database to hold anything replayable.
export function newReviewerToken() {
  return TOKEN_PREFIX + randomBytes(24).toString('base64url');
}

export function looksLikeReviewerToken(token) {
  return typeof token === 'string' && /^rvr_[A-Za-z0-9_-]{32}$/.test(token);
}

export const hashToken = (token) => createHash('sha256').update(String(token)).digest('hex');

// How long a browser stays proved. Thirty days, and not scoped to one review: a
// reviewer who has shown they read a mailbox has shown it, and that fact does
// not stop being true because the next link is for a different page. Scoping it
// per review would mean a regular client entering a code for every round of
// feedback, which is the friction that gets a tool routed around.
//
// The review link remains the credential for the review itself. This only
// answers "whose address is on this comment?".
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export const sessionExpiry = (now = Date.now()) => new Date(now + SESSION_TTL_MS).toISOString();
export const codeExpiry = (now = Date.now()) => new Date(now + CODE_TTL_MS).toISOString();

// Has an ISO timestamp from the database passed? Returns true for a missing or
// unparseable one, because "cannot tell when this expires" must not read as
// "still good".
export function isExpired(iso, now = Date.now()) {
  const ms = Date.parse(String(iso || ''));
  return !Number.isFinite(ms) || ms <= now;
}

/* ---------------- Throttles ---------------- */

// Two ceilings, both in memory, both for the same reason the comment throttle in
// lib/reviews.js is: these endpoints are reachable by anyone holding a link.
//
// Asking for a code *sends mail*, which is the expensive one — an unthrottled
// request endpoint is a way to use our mail server to post to somebody else's
// inbox. It is capped per address and per caller, so neither picking a fresh
// victim nor coming from a fresh address gets around it.
//
// Entering a code is capped per caller as well as by the per-code attempt
// counter, so somebody cannot ask for code after code and spend five guesses on
// each.
const REQUEST_WINDOW_MS = 15 * 60 * 1000;
const MAX_REQUESTS = 5;
const VERIFY_WINDOW_MS = 15 * 60 * 1000;
const MAX_VERIFIES = 20;

const buckets = new Map(); // key -> { count, first }

const take = (key, windowMs, max, now) => takeFixedWindow(buckets, key, windowMs, max, now);

/**
 * May this caller ask for another code? `keys` is every bucket it counts
 * against — the address and the IP — and all of them are charged, so a request
 * refused by one still costs the others nothing it has not already spent.
 *
 * @returns {{allowed: boolean, retryAfterSec: number}}
 */
export function checkCodeRequestRate(keys, now = Date.now()) {
  let worst = { allowed: true, retryAfterSec: 0 };
  for (const key of keys) {
    const r = take(`req:${key}`, REQUEST_WINDOW_MS, MAX_REQUESTS, now);
    if (!r.allowed && r.retryAfterSec > worst.retryAfterSec) worst = r;
  }
  return worst;
}

/** @returns {{allowed: boolean, retryAfterSec: number}} */
export function checkVerifyRate(key, now = Date.now()) {
  return take(`ver:${key}`, VERIFY_WINDOW_MS, MAX_VERIFIES, now);
}

export function sweepReviewerRates(now = Date.now()) {
  const longest = Math.max(REQUEST_WINDOW_MS, VERIFY_WINDOW_MS);
  for (const [key, b] of buckets) if (now - b.first > longest) buckets.delete(key);
}

// Test seam: the counters are module state, and one test must not inherit
// another's.
export function resetReviewerRates() {
  buckets.clear();
}

/* ---------------- The switch ---------------- */

// Whether a reviewer has to prove their address before commenting.
//
// Off by default, and deliberately so. Turning this on without a mail server
// would stop every shared link from taking feedback, and links already in
// somebody's inbox are the ones that would break — so an install that upgrades
// into this version behaves exactly as it did until somebody turns it on.
export const VERIFY_KEY = 'review_verify_email';

export function verifyEnabled() {
  try {
    return db.getSetting(VERIFY_KEY, 'off') === 'on';
  } catch {
    // No database yet — a migration, or a test that only wants the pure
    // functions above. Reads as off, which is the answer that breaks nothing.
    return false;
  }
}

export const setVerifyEnabled = (on) => db.setSetting(VERIFY_KEY, on ? 'on' : 'off');

/**
 * The effective answer, which is the one every caller wants: the switch *and* a
 * mail server to send with. Kept in one place so a setting left on after mail
 * was removed cannot lock reviewers out of a link with no way to get a code.
 */
export const verificationRequired = () => verifyEnabled() && mailConfigured();
