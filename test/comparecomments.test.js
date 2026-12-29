// Comments left on the Compare pane's page.
//
// Two decisions carry this feature, and both are tested here rather than
// through a browser: which of the app's four widths a Figma frame's width
// counts as, and whether coming back to a page finds the comments left on it
// last time. The second one is the whole feature — a pin that does not come
// back is a note nobody will ever read — and it rests on a single lookup, so
// that lookup is exercised against a real database rather than a stub.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as db from '../lib/db.js';
import {
  DEVICES,
  deviceForWidth,
  deviceWidth,
  mentionablePeople,
  newReviewToken,
  normaliseComment,
  normalisePin,
  publicPerson,
  resolveMentions,
  validateReview,
} from '../lib/reviews.js';

/* ---------------- Which width is which device ---------------- */

test('the four widths name themselves', () => {
  for (const d of DEVICES) {
    assert.equal(deviceForWidth(d.width), d.key, `${d.width} is ${d.key}`);
  }
});

test('a frame width nobody offers lands on the nearest one', () => {
  // The widths Figma frames actually come in. A MacBook mock is a desktop
  // layout, a 768 tablet frame is a tablet one — "the widest that fits" would
  // file that second one under Phone, which is why this is nearest rather than
  // a band.
  assert.equal(deviceForWidth(1512), 'desktop');
  assert.equal(deviceForWidth(1366), 'desktop');
  assert.equal(deviceForWidth(768), 'tablet');
  assert.equal(deviceForWidth(834), 'tablet');
  assert.equal(deviceForWidth(430), 'phone');
  assert.equal(deviceForWidth(375), 'phone');
  assert.equal(deviceForWidth(2560), 'wide');
});

test('a width that is not a number is a desktop rather than a crash', () => {
  // It arrives from a browser, so it can be anything. A comment is worth more
  // than a refusal over which band to file it under.
  for (const bad of [null, undefined, '', 'wide', NaN, 0, -100]) {
    assert.equal(deviceForWidth(bad), 'desktop');
  }
});

test('the band a compare opens its review at is one of the four', () => {
  // validateReview turns the band back into a width, and that width is what the
  // share link opens on — so a band it did not recognise would silently open a
  // 1440 review on a phone design.
  const r = validateReview({ url: 'https://shop.example.com/x', device: deviceForWidth(390) });
  assert.equal(r.viewportW, deviceWidth('phone'));
  assert.equal(r.viewportW, 390);
});

/* ---------------- Finding a page's comments again ---------------- */

// One scratch database for the file, in a temp directory that goes at the end.
// lib/db.js holds a single connection for the process and has no way to shut it
// again, so a database per test is not available — the tests below use a URL of
// their own instead, which is the thing being looked up anyway.
const dir = mkdtempSync(join(tmpdir(), 'compare-comments-'));
db.openDb(join(dir, 'data.db'));

after(() => {
  // The connection is still open, and Windows will not unlink a file SQLite
  // holds. Best effort: the directory is the OS's to clear either way.
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    /* left for the OS */
  }
});

const makeReview = (url, extra = {}) =>
  db.createReview({
    ...validateReview({ url }),
    token: newReviewToken(),
    ...extra,
  });

test('a page with nothing said about it has no review', () => {
  // The Compare pane leans on this: it asks about every page it renders, and
  // "nobody has commented here" is the normal answer rather than an error.
  assert.equal(db.reviewByUrl('https://shop.example.com/nothing-said-here'), null);
});

test('a page found again is the same review, so its comments come back', () => {
  const url = 'https://shop.example.com/home-viewing-service';
  const review = makeReview(url);
  db.addReviewComment(review.id, {
    authorName: 'Priya',
    body: 'The hero sits 40px too low.',
    xPct: 0.5,
    yPx: 820,
    viewportW: 1920,
    device: 'wide',
    path: '/home-viewing-service',
  });

  const found = db.reviewByUrl(url);
  assert.equal(found.id, review.id);
  const comments = db.listReviewComments(found.id);
  assert.equal(comments.length, 1);
  assert.equal(comments[0].body, 'The hero sits 40px too low.');
  // The width it was placed at survives the round trip. It is what the pane
  // filters on — a pin's Y is a distance down a document, and that document is
  // laid out differently at every width.
  assert.equal(comments[0].viewport_w, 1920);
  assert.equal(comments[0].path, '/home-viewing-service');
});

test('another page on the same site is not the same review', () => {
  const a = makeReview('https://shop.example.com/sofas');
  const b = makeReview('https://shop.example.com/chairs');
  assert.equal(db.reviewByUrl('https://shop.example.com/sofas').id, a.id);
  assert.equal(db.reviewByUrl('https://shop.example.com/chairs').id, b.id);
  assert.notEqual(a.id, b.id);
});

test('a review made anywhere else is the one a compare adds to', () => {
  // Same page, same feedback thread. A compare that started its own would put
  // two entries for one page in the Visual feedback list, and split what was
  // said about it across both.
  const url = 'https://shop.example.com/stools';
  const fromDashboard = makeReview(url, { title: 'Stools — client sign-off' });
  assert.equal(db.reviewByUrl(url).id, fromDashboard.id);
  assert.equal(db.reviewByUrl(url).title, 'Stools — client sign-off');
});

test('a closed review is left closed, and the newest live one wins', () => {
  const url = 'https://shop.example.com/corner-sofas';
  const done = makeReview(url);
  db.updateReview(done.id, { status: 'closed' });
  // Nothing live for this page now: a closed review is a thread somebody signed
  // off, and new feedback must not reopen that decision behind their back. The
  // route creates a fresh review instead.
  assert.equal(db.reviewByUrl(url), null);

  const fresh = makeReview(url);
  assert.equal(db.reviewByUrl(url).id, fresh.id);

  // And a revoked link is gone for the same reason it is gone everywhere else.
  db.updateReview(fresh.id, { revoked: true });
  assert.equal(db.reviewByUrl(url), null);
});

/* ---------------- What a comment may carry ----------------

   The Compare pane draws the review page's own composer and thread, so a
   comment left there has to be able to hold everything one of those offers: a
   label, the people it named, a picture, and a reply under it. These are the
   decisions the route makes about that — the vocabulary it validates against,
   the mentions it resolves, and what a reply inherits — none of which need a
   server to check. */

test('a reply inherits its parent page and leaves no pin of its own', () => {
  const url = 'https://shop.example.com/leathers';
  const review = makeReview(url);
  const parent = db.addReviewComment(review.id, {
    authorName: 'Priya',
    body: 'This heading should be the serif.',
    xPct: 0.4,
    yPx: 300,
    viewportW: 1920,
    device: 'wide',
    path: '/leathers',
  });
  const reply = db.addReviewComment(review.id, {
    parentId: parent.id,
    authorName: 'Govind',
    body: 'Agreed — it is the wrong family across the section.',
  });

  // A pin is a place on one rendering of one page. A reply is read on its
  // parent's pin, so giving it one of its own would draw a second marker for
  // the same note.
  assert.equal(reply.parent_id, parent.id);
  assert.equal(reply.x_pct, null);
  assert.equal(reply.y_px, null);
  assert.equal(reply.viewport_w, null);
  assert.equal(reply.path, null);

  // Both come back, oldest first, which is what makes the numbering stable.
  const rows = db.listReviewComments(review.id);
  assert.deepEqual(
    rows.map((c) => c.id),
    [parent.id, reply.id]
  );
});

test('a label is kept only when the review offers it', () => {
  // The pane sends whatever is in its dropdown, and that list can change
  // between the page loading and the comment being sent. An unknown one is
  // dropped rather than refused — losing a tag is better than losing feedback.
  const offered = [{ name: 'Design', colour: '#3a104a' }];
  const pin = { xPct: 0.5, yPx: 100, device: 'wide' };
  const base = { authorName: 'Govind', authorEmail: 'g@example.test', body: 'Check this icon' };

  const tagged = normaliseComment({ ...base, ...pin, label: 'Design' }, { labels: offered });
  assert.equal(tagged.label, 'Design');

  const invented = normaliseComment({ ...base, ...pin, label: 'Urgent' }, { labels: offered });
  assert.equal(invented.label, null);
  assert.equal(invented.body, 'Check this icon', 'and the comment itself is untouched');

  // Before the first comment there is no review, so nothing is offered and
  // every label drops. That is the same rule, not a special case.
  assert.equal(normaliseComment({ ...base, ...pin, label: 'Design' }, { labels: [] }).label, null);
});

test('a pin is clamped to the picture it was placed on', () => {
  // The height comes from the box that was clicked, so a stored pin can never
  // point past the bottom of the capture it describes.
  const pin = normalisePin({ xPct: 1.4, yPx: 9999, pageHeight: 5635, device: 'wide' });
  assert.equal(pin.xPct, 1);
  assert.equal(pin.yPx, 5635);
  assert.equal(pin.device, 'wide');
});

test('only people this page offers can be mentioned', () => {
  // Resolved against the roster the review actually has, so an id a stale pane
  // remembered from another page reaches nobody.
  const people = mentionablePeople({
    reviewers: [{ author_name: 'Priya', author_email: 'priya@example.test' }],
    users: [{ username: 'govind', email: 'govind@example.test' }],
  });
  assert.ok(people.length >= 2, 'both the reviewer and the account are offered');

  const ids = people.map((p) => p.id);
  const kept = resolveMentions([ids[0], 'somebody-else'], people);
  assert.deepEqual(
    kept.map((p) => p.id),
    [ids[0]]
  );
  assert.deepEqual(resolveMentions(undefined, people), []);
});

test('a page with no review yet still has people to mention', () => {
  // The first comment is written before there is a review to hang a roster off,
  // and a composer whose `@` did nothing until the second comment would be an
  // odd thing to explain. The install's accounts are the answer until then.
  const people = mentionablePeople({
    reviewers: [],
    users: [{ username: 'govind', email: 'govind@example.test' }],
  });
  assert.equal(people.length, 1);
  assert.equal(people[0].name, 'govind');
  // The roster is built with addresses on it, because an address is what makes
  // two people with one name two people. What the pane is handed is this, put
  // through publicPerson — a name to write into the text and an id to send
  // back, and no way to reach anybody.
  assert.equal(publicPerson(people[0]).email, undefined);
  assert.deepEqual(Object.keys(publicPerson(people[0])).sort(), ['id', 'kind', 'me', 'name']);
});
