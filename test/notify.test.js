// Whether an alert fires, and what it says. The decision logic is what stops
// this becoming either noise or silence, so it is tested without any network.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import {
  shouldNotify,
  buildMessage,
  payloadFor,
  reviewCommentsNotify,
  setReviewCommentsNotify,
  REVIEW_NOTIFY_KEY,
} from '../lib/notify.js';
import * as db from '../lib/db.js';

const run = (over = {}) => ({ status: 'done', overall: 'ISSUES FOUND', version: '0.2', ...over });
const diff = (added = 0, fixed = 0, ongoing = 0) => ({
  added: Array.from({ length: added }, (_, i) => ({ type: 'Broken image', url: 'https://x.test/' + i, detail: 'logo-' + i + '.png' })),
  fixed: Array.from({ length: fixed }, () => ({ type: 'Slow load', url: '' })),
  ongoing: Array.from({ length: ongoing }, () => ({ type: 'JavaScript error', url: '' })),
});

test('off never notifies', () => {
  assert.equal(shouldNotify('off', run(), diff(5)), false);
  assert.equal(shouldNotify('off', run({ status: 'error' }), null), false);
});

test('an unknown mode is treated as off rather than as always', () => {
  assert.equal(shouldNotify('', run(), diff(5)), false);
  assert.equal(shouldNotify(undefined, run(), diff(5)), false);
  assert.equal(shouldNotify('everything', run(), diff(5)), false);
});

test('always notifies even on a clean run', () => {
  assert.equal(shouldNotify('always', run({ overall: 'PASS' }), diff(0, 0, 0)), true);
});

test('new notifies only when this version introduced something', () => {
  assert.equal(shouldNotify('new', run(), diff(1)), true, 'one new issue fires');
  assert.equal(shouldNotify('new', run(), diff(0, 3, 4)), false, 'fixes and existing issues stay quiet');
  assert.equal(shouldNotify('new', run({ overall: 'PASS' }), diff(0)), false);
});

test('new notifies on a failed run, which has no diff to compare', () => {
  assert.equal(shouldNotify('new', run({ status: 'error' }), null), true);
});

test('a first run with no baseline notifies only if it found something', () => {
  assert.equal(shouldNotify('new', { status: 'done', issueCount: 4 }, null), true);
  assert.equal(shouldNotify('new', { status: 'done', issueCount: 0 }, null), false);
});

test('the message names the site, version and what changed', () => {
  const m = buildMessage({
    site: { name: 'Baby Snooze', url: 'https://babysnooze.co.uk' },
    run: run(),
    diff: diff(2, 1, 3),
    results: { summary: { overall: 'ISSUES FOUND', pagesChecked: 12, funcFail: 1 } },
    dashboardUrl: 'http://localhost:3000/dashboard.html',
  });
  assert.match(m.title, /Baby Snooze/);
  assert.match(m.title, /2 new issues/);
  assert.match(m.text, /v0\.2/);
  assert.match(m.text, /\+2 new \/ -1 fixed \/ 3 still open/);
  assert.match(m.text, /Failed tests: 1/);
  assert.match(m.text, /New this version:/);
  assert.match(m.text, /babysnooze\.co\.uk/);
  assert.match(m.text, /localhost:3000/);
});

test('a clean run reads as all clear, not as an alarm', () => {
  const m = buildMessage({
    site: { name: 'Shop', url: 'https://s.test' },
    run: run({ overall: 'PASS' }),
    diff: diff(0, 2, 0),
    results: { summary: { overall: 'PASS', pagesChecked: 5 } },
  });
  assert.match(m.title, /✅/);
  assert.match(m.title, /all clear/);
});

test('a failed run says so and carries the error', () => {
  const m = buildMessage({
    site: { name: 'Shop', url: 'https://s.test' },
    run: run({ status: 'error', error: 'net::ERR_NAME_NOT_RESOLVED' }),
    diff: null,
    results: null,
  });
  assert.match(m.title, /run failed/);
  assert.match(m.text, /ERR_NAME_NOT_RESOLVED/);
});

test('the new check categories appear when present', () => {
  const m = buildMessage({
    site: { name: 'Shop', url: 'https://s.test' },
    run: run(),
    diff: diff(1),
    results: { summary: { a11yIssues: 7, seoIssues: 3, lcpMs: 4200, sslDaysLeft: 5 } },
  });
  assert.match(m.text, /Accessibility: 7 serious\/critical/);
  assert.match(m.text, /SEO: 3 finding/);
  assert.match(m.text, /LCP: 4200ms/);
  assert.match(m.text, /Certificate: expires in 5 day/);
});

test('a healthy certificate is not mentioned', () => {
  const m = buildMessage({
    site: { name: 'Shop', url: 'https://s.test' },
    run: run(),
    diff: diff(1),
    results: { summary: { sslDaysLeft: 200 } },
  });
  assert.doesNotMatch(m.text, /Certificate/);
});

test('the payload shape matches the destination', () => {
  const msg = { title: 'T', text: 'B' };
  assert.deepEqual(payloadFor('https://hooks.slack.com/services/x', msg), { text: 'T\nB' });
  assert.ok('content' in payloadFor('https://discord.com/api/webhooks/1/2', msg));
  assert.ok('title' in payloadFor('https://mycorp.webhook.office.com/x', msg));
  assert.deepEqual(payloadFor('https://chat.googleapis.com/v1/spaces/x', msg), { text: 'T\nB' });
  const unknown = payloadFor('https://my-own-receiver.test/hook', msg);
  assert.ok(unknown.title && unknown.text && unknown.message, 'unknown targets get every field');
});

test('the Discord payload stays under its hard length limit', () => {
  const long = { title: 'T', text: 'x'.repeat(5000) };
  assert.ok(payloadFor('https://discord.com/api/webhooks/1/2', long).content.length <= 1900);
});

test('listed issues carry their detail, not just their type', () => {
  // Five accessibility findings on one page are five different elements. Listing
  // the type and URL alone would print the same line five times.
  const m = buildMessage({
    site: { name: 'Shop', url: 'https://s.test' },
    run: run(),
    diff: {
      added: [
        { type: 'Accessibility', url: 'https://s.test/', detail: '[serious] Contrast — .usp-text' },
        { type: 'Accessibility', url: 'https://s.test/', detail: '[serious] Contrast — .nav-link' },
      ],
      fixed: [],
      ongoing: [],
    },
    results: { summary: {} },
  });
  assert.match(m.text, /\.usp-text/);
  assert.match(m.text, /\.nav-link/);
  const lines = m.text.split('\n').filter((l) => l.startsWith('• '));
  assert.equal(new Set(lines).size, lines.length, 'each listed issue must read differently');
});

/* ---------------- The review-comment switch ---------------- */

// This is the only part of this module that reads stored state, so it gets a
// throwaway database rather than the app's own. Opened before the tests run,
// because openDb() caches its connection the first time it is called.
//
// The random half of the name is what makes it throwaway. The pid alone is not
// unique over time: the cleanup below cannot delete the file on Windows, so
// every run leaves one behind, and the day the OS hands a later run a recycled
// pid that test file opens a *populated* database. The first assertion here is
// "nothing stored on a fresh database", so the whole file fails at once — and
// only sometimes, which reads as a real intermittent bug in the code under
// test rather than as the collision it is. Measured: 165 of these had piled up
// in one temp directory.
const TEST_DB = join(tmpdir(), `site-tester-notify-${process.pid}-${randomUUID().slice(0, 8)}.db`);

before(() => db.openDb(TEST_DB));
after(() => {
  // Best effort: on Windows the file is still held open by the connection.
  for (const suffix of ['', '-wal', '-shm']) {
    try { rmSync(TEST_DB + suffix); } catch { /* leave it in the temp dir */ }
  }
});

test('comment alerts default to on, so adding the switch changed nothing', () => {
  assert.equal(db.getSetting(REVIEW_NOTIFY_KEY), null, 'nothing stored on a fresh database');
  assert.equal(reviewCommentsNotify(), true);
});

test('the switch round-trips both ways', () => {
  setReviewCommentsNotify(false);
  assert.equal(reviewCommentsNotify(), false);
  setReviewCommentsNotify(true);
  assert.equal(reviewCommentsNotify(), true);
});

test('anything other than a stored "off" means on', () => {
  // The column is free text, so a value written by an older version, by hand,
  // or by a future setting must not accidentally silence the alerts.
  for (const stored of ['on', 'yes', '1', 'true', '', 'nonsense']) {
    db.setSetting(REVIEW_NOTIFY_KEY, stored);
    assert.equal(reviewCommentsNotify(), true, `"${stored}" should not read as off`);
  }
  db.setSetting(REVIEW_NOTIFY_KEY, 'off');
  assert.equal(reviewCommentsNotify(), false);
});

/* ---------------- The capture cap ---------------- */

// Commenting on a page needs an image of it, and an image is a real page load
// plus a few megabytes — so a review can only hold so many pages. What matters
// is *which* page gets dropped: a page holding comments must not, or the
// feedback on it would be left pinned to nothing.

const site = () => db.createSite({ url: 'https://cap.test/', name: 'Cap' }).id;
let tokenSeq = 0;
const review = (siteId) =>
  db.createReview({
    siteId,
    runId: null,
    // Unique per review: the column is, and every test here wants its own.
    token: 'rvw_' + String(++tokenSeq).padStart(32, 'c'),
    title: 'Cap',
    url: 'https://cap.test/',
    deadline: null,
    createdBy: null,
    viewportW: 1440,
  }).id;

// Captured in order, which is the order they evict in — two captures in the
// same millisecond share a timestamp, so insertion order is the tie-break.
const capture = (reviewId, path) =>
  db.saveReviewCapture(reviewId, {
    device: 'desktop', path, width: 1440, mode: 'shot', pageHeight: 1000, shot: Buffer.from('x'),
  });

test('a page is captured once and counted once, however many widths', () => {
  const r = review(site());
  capture(r, '/');
  db.saveReviewCapture(r, { device: 'phone', path: '/', width: 390, mode: 'shot', pageHeight: 9, shot: Buffer.from('y') });
  assert.equal(db.countReviewCapturePaths(r), 1, 'two widths of one page are one page');
  assert.equal(db.getReviewCapture(r, 'desktop', '/').page_height, 1000);
  assert.equal(db.getReviewCapture(r, 'phone', '/').page_height, 9);
});

test('the same page at the same width is replaced, not added', () => {
  const r = review(site());
  capture(r, '/sofas');
  capture(r, '/sofas');
  assert.equal(db.listReviewCaptures(r).length, 1);
});

test('room is made by dropping the least recently captured page', () => {
  const r = review(site());
  capture(r, '/');
  capture(r, '/old');
  capture(r, '/new');

  assert.equal(db.makeRoomForCapture(r, '/', 3), true);
  const left = db.listReviewCaptures(r).map((c) => c.path).sort();
  assert.deepEqual(left, ['/', '/new'], 'the oldest went, and never the entry page');
});

test('a page holding comments is never dropped to make room', () => {
  const r = review(site());
  capture(r, '/');
  capture(r, '/commented');
  capture(r, '/quiet');
  db.addReviewComment(r, {
    authorName: 'A', body: 'the price is wrong', xPct: 0.5, yPx: 10,
    device: 'desktop', path: '/commented',
  });

  assert.equal(db.makeRoomForCapture(r, '/', 3), true);
  const left = db.listReviewCaptures(r).map((c) => c.path).sort();
  assert.deepEqual(left, ['/', '/commented'], 'the quiet page went, though it was newer');
});

test('a review whose every page holds comments has no room to give', () => {
  const r = review(site());
  capture(r, '/');
  for (const path of ['/a', '/b']) {
    capture(r, path);
    db.addReviewComment(r, { authorName: 'A', body: 'note', xPct: 0.1, yPx: 1, device: 'desktop', path });
  }
  // Said rather than silently throwing somebody's feedback away — the endpoint
  // turns this into a message the reviewer can act on.
  assert.equal(db.makeRoomForCapture(r, '/', 3), false);
  assert.equal(db.countReviewCapturePaths(r), 3, 'nothing was dropped');
});
