// Proving that a reviewer owns the address they typed.
//
// The decisions worth pinning down here are the ones that make a six-digit code
// safe to email: how long it lives, how many guesses it takes, that it cannot be
// replayed against another address, and that asking for one is capped. None of
// them need a database or a mail server, which is why they live in
// lib/reviewers.js rather than in the route that calls them.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CODE_LENGTH,
  CODE_TTL_MS,
  MAX_CODE_ATTEMPTS,
  SESSION_TTL_MS,
  TOKEN_PREFIX,
  newCode,
  looksLikeCode,
  hashCode,
  codeMatches,
  newReviewerToken,
  looksLikeReviewerToken,
  hashToken,
  codeExpiry,
  sessionExpiry,
  isExpired,
  checkCodeRequestRate,
  checkVerifyRate,
  resetReviewerRates,
  sweepReviewerRates,
} from '../lib/reviewers.js';
import { reviewerCodeMessage } from '../lib/mailer.js';

/* ---------------- Codes ---------------- */

test('minted codes are six digits, leading zeros kept', () => {
  for (let i = 0; i < 500; i++) {
    const code = newCode();
    assert.equal(code.length, CODE_LENGTH, `${code} should be ${CODE_LENGTH} characters`);
    assert.ok(/^\d+$/.test(code), `${code} should be digits only`);
    assert.ok(looksLikeCode(code));
  }
});

// Not a statistical test — it is a "did somebody swap randomInt for
// Math.random() % 1000000" test. A constant generator or one that never emits a
// leading zero is what this catches.
test('minted codes are spread across the range', () => {
  const seen = new Set();
  let leadingZero = false;
  for (let i = 0; i < 2000; i++) {
    const code = newCode();
    seen.add(code);
    if (code[0] === '0') leadingZero = true;
  }
  assert.ok(seen.size > 1900, 'codes should almost never repeat over 2000 draws');
  assert.ok(leadingZero, 'codes below 100000 must keep their leading zero');
});

test('looksLikeCode rejects anything that is not six digits', () => {
  for (const bad of ['', '12345', '1234567', 'abcdef', '12 45 6', '12345a', null, undefined, 123456]) {
    assert.equal(looksLikeCode(bad), false, `${bad} should not look like a code`);
  }
  // Surrounding whitespace is the reviewer pasting from an email, not a
  // different code.
  assert.equal(looksLikeCode(' 123456 '), true);
});

test('a code is bound to the address it was sent to', () => {
  const code = '123456';
  const hash = hashCode('priya@example.com', code);

  assert.ok(codeMatches('priya@example.com', code, hash));
  // The same six digits, a different mailbox. Without the binding, a code
  // intercepted for one address would verify any other.
  assert.equal(codeMatches('raj@example.com', code, hash), false);
  assert.equal(codeMatches('priya@example.com', '123457', hash), false);
});

test('the stored hash is not the code', () => {
  const hash = hashCode('priya@example.com', '123456');
  assert.equal(hash.length, 64, 'SHA-256 hex');
  assert.ok(!hash.includes('123456'));
});

test('case in the address does not make a second person', () => {
  const hash = hashCode('Priya@Example.com', '123456');
  assert.ok(codeMatches('priya@example.com', '123456', hash));
});

test('codeMatches refuses a missing or malformed stored hash', () => {
  for (const stored of ['', null, undefined, 'short']) {
    assert.equal(codeMatches('priya@example.com', '123456', stored), false);
  }
});

/* ---------------- Tokens ---------------- */

test('minted reviewer tokens are unique and pass the shape check', () => {
  const seen = new Set();
  for (let i = 0; i < 200; i++) {
    const t = newReviewerToken();
    assert.ok(looksLikeReviewerToken(t), `${t} should be a well-formed token`);
    assert.ok(t.startsWith(TOKEN_PREFIX));
    seen.add(t);
  }
  assert.equal(seen.size, 200, 'no two tokens may collide');
});

test('looksLikeReviewerToken rejects anything that is not a full token', () => {
  const good = newReviewerToken();
  for (const bad of [
    '',
    null,
    undefined,
    'rvr_',
    good.slice(0, -1),
    good + 'x',
    // A review token is not a reviewer token. They are different credentials
    // for different questions, and one must never be accepted for the other.
    good.replace('rvr_', 'rvw_'),
    good.replace('rvr_', ''),
    'rvr_' + '!'.repeat(32),
  ]) {
    assert.equal(looksLikeReviewerToken(bad), false, `${bad} should not look like a token`);
  }
  assert.equal(looksLikeReviewerToken(good), true);
});

test('the stored token hash is not the token', () => {
  const token = newReviewerToken();
  const hash = hashToken(token);
  assert.equal(hash.length, 64);
  assert.ok(!hash.includes(token.slice(4)));
  assert.equal(hashToken(token), hash, 'hashing is stable');
  assert.notEqual(hashToken(newReviewerToken()), hash);
});

/* ---------------- Expiry ---------------- */

test('a code expires ten minutes out and a session thirty days', () => {
  const now = Date.UTC(2026, 0, 1);
  assert.equal(Date.parse(codeExpiry(now)) - now, CODE_TTL_MS);
  assert.equal(Date.parse(sessionExpiry(now)) - now, SESSION_TTL_MS);
  assert.equal(CODE_TTL_MS, 10 * 60 * 1000);
  assert.equal(SESSION_TTL_MS, 30 * 24 * 60 * 60 * 1000);
});

test('isExpired treats an unreadable timestamp as expired', () => {
  const now = Date.UTC(2026, 0, 1);
  assert.equal(isExpired(new Date(now + 1000).toISOString(), now), false);
  assert.equal(isExpired(new Date(now - 1000).toISOString(), now), true);
  // Exactly on the boundary is past it: a code good for "no time at all" is not
  // good.
  assert.equal(isExpired(new Date(now).toISOString(), now), true);
  // "Cannot tell" must never read as "still good".
  for (const bad of ['', null, undefined, 'soon', {}]) {
    assert.equal(isExpired(bad, now), true, `${bad} should read as expired`);
  }
});

test('five guesses is the cap', () => {
  assert.equal(MAX_CODE_ATTEMPTS, 5);
});

/* ---------------- Throttles ---------------- */

test('a code can be asked for five times in the window, then not', () => {
  resetReviewerRates();
  const keys = ['email:priya@example.com', 'ip:203.0.113.9'];
  for (let i = 0; i < 5; i++) {
    assert.equal(checkCodeRequestRate(keys).allowed, true, `request ${i + 1} should be allowed`);
  }
  const blocked = checkCodeRequestRate(keys);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSec > 0, 'a refusal has to say when to come back');
});

test('the address is capped even when the caller moves', () => {
  resetReviewerRates();
  // Five requests for one address from five different addresses: the mailbox
  // being flooded is the same one, so the fifth must still be the last.
  for (let i = 0; i < 5; i++) {
    const r = checkCodeRequestRate(['email:priya@example.com', `ip:198.51.100.${i}`]);
    assert.equal(r.allowed, true);
  }
  assert.equal(
    checkCodeRequestRate(['email:priya@example.com', 'ip:198.51.100.99']).allowed,
    false,
    'a fresh IP must not buy more mail to the same address'
  );
});

test('the caller is capped even when the address changes', () => {
  resetReviewerRates();
  for (let i = 0; i < 5; i++) {
    const r = checkCodeRequestRate([`email:person${i}@example.com`, 'ip:203.0.113.5']);
    assert.equal(r.allowed, true);
  }
  assert.equal(
    checkCodeRequestRate(['email:someone-else@example.com', 'ip:203.0.113.5']).allowed,
    false,
    'picking a fresh victim must not get around the per-caller cap'
  );
});

test('one address being throttled does not throttle another', () => {
  resetReviewerRates();
  for (let i = 0; i < 5; i++) checkCodeRequestRate(['email:priya@example.com', 'ip:203.0.113.1']);
  assert.equal(
    checkCodeRequestRate(['email:raj@example.com', 'ip:203.0.113.2']).allowed,
    true
  );
});

test('the window reopens once it has passed', () => {
  resetReviewerRates();
  const keys = ['email:priya@example.com', 'ip:203.0.113.9'];
  const start = 1_000_000;
  for (let i = 0; i < 5; i++) checkCodeRequestRate(keys, start);
  assert.equal(checkCodeRequestRate(keys, start).allowed, false);
  assert.equal(
    checkCodeRequestRate(keys, start + 15 * 60 * 1000 + 1).allowed,
    true,
    'fifteen minutes later it should be allowed again'
  );
});

test('entering codes is capped separately from asking for them', () => {
  resetReviewerRates();
  // Twenty guesses across however many codes, then stop. Well above the five a
  // single code allows, so a reviewer who fat-fingers one and asks for another
  // never meets it.
  for (let i = 0; i < 20; i++) {
    assert.equal(checkVerifyRate('ip:203.0.113.9').allowed, true, `verify ${i + 1}`);
  }
  assert.equal(checkVerifyRate('ip:203.0.113.9').allowed, false);
  // And asking for a code is untouched by it — they are different buckets.
  assert.equal(
    checkCodeRequestRate(['email:priya@example.com', 'ip:203.0.113.9']).allowed,
    true
  );
});

test('the sweep drops buckets that have aged out and keeps the rest', () => {
  resetReviewerRates();
  const start = 1_000_000;
  const old = ['email:old@example.com', 'ip:203.0.113.1'];
  for (let i = 0; i < 5; i++) checkCodeRequestRate(old, start);

  const later = start + 16 * 60 * 1000;
  const fresh = ['email:fresh@example.com', 'ip:203.0.113.2'];
  for (let i = 0; i < 5; i++) checkCodeRequestRate(fresh, later);

  sweepReviewerRates(later);
  // The old bucket is gone, so its address starts over...
  assert.equal(checkCodeRequestRate(old, later).allowed, true);
  // ...while the one still inside its window is untouched.
  assert.equal(checkCodeRequestRate(fresh, later).allowed, false);
});

/* ---------------- The message ---------------- */

test('the code email carries the code, the review and the expiry', () => {
  const msg = reviewerCodeMessage({
    code: '042318',
    reviewTitle: 'nextdivan.com/beds',
    ttlMs: CODE_TTL_MS,
  });

  // In the subject as well as the body: most people read it off the
  // notification without opening the message.
  assert.ok(msg.subject.includes('042318'));
  assert.ok(msg.subject.includes('nextdivan.com/beds'));

  for (const body of [msg.text, msg.html]) {
    assert.ok(body.includes('042318'), 'the code has to be in both bodies');
    assert.ok(body.includes('10 minutes'), 'and how long it lasts');
    assert.ok(/ignore this email/i.test(body), 'and a way out for somebody who did not ask');
  }
  // Naming the review is what stops a bare six digits reading as phishing.
  assert.ok(msg.html.includes('nextdivan.com/beds'));
});

test('the code email still reads without a review title', () => {
  const msg = reviewerCodeMessage({ code: '000001' });
  assert.ok(msg.subject.includes('000001'));
  assert.ok(!msg.subject.includes('undefined'));
  assert.ok(!msg.text.includes('undefined'));
  assert.ok(!msg.html.includes('“”'), 'an empty title must not leave empty quotes behind');
});

test('a review title cannot inject markup into the email', () => {
  const msg = reviewerCodeMessage({
    code: '123456',
    reviewTitle: '<img src=x onerror="alert(1)">',
  });
  assert.ok(!msg.html.includes('<img'), 'the title is escaped in the HTML body');
  assert.ok(msg.html.includes('&lt;img'));
});
