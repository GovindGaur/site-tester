// Password hashing, validation, cookie handling and login throttling.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  hashPassword,
  verifyPassword,
  validatePassword,
  validateUsername,
  newSessionId,
  readCookie,
  sessionCookie,
  clearCookie,
  SESSION_COOKIE,
  checkRateLimit,
  recordFailure,
  clearFailures,
  rateLimitKeys,
  sweepRateLimit,
} from '../lib/auth.js';

test('a hash verifies against its own password and nothing else', () => {
  const stored = hashPassword('correct horse battery');
  assert.equal(verifyPassword('correct horse battery', stored), true);
  assert.equal(verifyPassword('correct horse batter', stored), false);
  assert.equal(verifyPassword('', stored), false);
});

test('the same password hashes differently every time (unique salt)', () => {
  assert.notEqual(hashPassword('same'), hashPassword('same'));
});

test('verifyPassword rejects malformed stored values instead of throwing', () => {
  for (const bad of [null, undefined, '', 'nonsense', 'bcrypt$1$2$3$4$5', 'scrypt$only']) {
    assert.equal(verifyPassword('x', bad), false);
  }
});

test('validatePassword enforces length, repetition and username reuse', () => {
  assert.equal(validatePassword('abcdef'), null);
  assert.match(validatePassword('abc'), /at least 6/);
  assert.match(validatePassword('a'.repeat(201)), /at most 200/);
  assert.match(validatePassword('aaaaaaaa'), /repeated character/);
  assert.match(validatePassword('myuser123', 'myuser'), /must not contain your username/);
  assert.match(validatePassword('MYUSER123', 'myuser'), /must not contain your username/, 'case-insensitive');
  assert.equal(validatePassword('unrelated-phrase', 'myuser'), null);
});

test('validateUsername enforces length and character set', () => {
  assert.equal(validateUsername('good.name-1_x'), null);
  assert.match(validateUsername('ab'), /3-40/);
  assert.match(validateUsername('a'.repeat(41)), /3-40/);
  assert.match(validateUsername('has space'), /may only contain/);
  assert.match(validateUsername('has@sign'), /may only contain/);
  assert.equal(validateUsername('  padded  '), null, 'trimmed before checking');
});

test('session ids are long and unique', () => {
  const ids = new Set(Array.from({ length: 200 }, newSessionId));
  assert.equal(ids.size, 200);
  assert.ok(newSessionId().length >= 40);
});

test('readCookie finds the right value among several', () => {
  const req = { headers: { cookie: `other=1; ${SESSION_COOKIE}=abc123; trailing=2` } };
  assert.equal(readCookie(req, SESSION_COOKIE), 'abc123');
  assert.equal(readCookie(req, 'other'), '1');
  assert.equal(readCookie(req, 'absent'), null);
  assert.equal(readCookie({ headers: {} }, SESSION_COOKIE), null);
});

test('readCookie survives a malformed percent-encoding', () => {
  const req = { headers: { cookie: `${SESSION_COOKIE}=%E0%A4%A` } };
  assert.equal(readCookie(req, SESSION_COOKIE), '%E0%A4%A');
});

test('the session cookie is HttpOnly and SameSite, and Secure only when asked', () => {
  const plain = sessionCookie('sid1', { secure: false });
  assert.match(plain, /HttpOnly/);
  assert.match(plain, /SameSite=Lax/);
  assert.match(plain, /Path=\//);
  assert.doesNotMatch(plain, /Secure/);
  assert.match(sessionCookie('sid1', { secure: true }), /Secure/);
});

test('clearCookie expires the cookie immediately', () => {
  assert.match(clearCookie({ secure: false }), /Max-Age=0/);
});

test('login throttling locks out after the attempt limit and can be cleared', () => {
  const keys = rateLimitKeys('10.0.0.1', 'someone');
  assert.equal(checkRateLimit(keys).locked, false);
  for (let i = 0; i < 8; i++) recordFailure(keys);
  const limited = checkRateLimit(keys);
  assert.equal(limited.locked, true);
  assert.ok(limited.retryAfterSec > 0);

  clearFailures(keys);
  assert.equal(checkRateLimit(keys).locked, false, 'a correct password clears the counter');
});

test('throttling counts the username separately from the address', () => {
  const fromA = rateLimitKeys('10.0.0.2', 'victim');
  for (let i = 0; i < 8; i++) recordFailure(fromA);
  // A different address guessing the same account is already locked out.
  const fromB = rateLimitKeys('10.0.0.3', 'victim');
  assert.equal(checkRateLimit(fromB).locked, true);
  clearFailures(fromA);
  clearFailures(fromB);
});

test('expired throttle buckets are swept', () => {
  const keys = rateLimitKeys('10.0.0.4', 'sweepme');
  const longAgo = Date.now() - 60 * 60 * 1000;
  for (let i = 0; i < 8; i++) recordFailure(keys, longAgo);
  assert.equal(checkRateLimit(keys, longAgo + 1000).locked, true);
  sweepRateLimit(Date.now());
  assert.equal(checkRateLimit(keys).locked, false);
});
