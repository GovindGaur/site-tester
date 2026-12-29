// Shareable reviews. This is the one feature with an unauthenticated endpoint
// behind it, so the tests here are weighted towards the decisions that keep it
// safe: what a guest is allowed to see, what a token has to look like, when a
// review stops accepting writes, and what happens to input nobody vouched for.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  publicComment,
  entryPathOf,
  normalisePath,
  MAX_PATH,
  ENTRY_PATH,
  newReviewToken,
  looksLikeToken,
  tokenMatches,
  effectiveStatus,
  canComment,
  statusReason,
  validateUrl,
  validateEmail,
  validateDeadline,
  validateReview,
  normalisePin,
  normaliseComment,
  publicReview,
  shareUrl,
  checkCommentRate,
  resetCommentRate,
  deviceWidth,
  isDevice,
  DEVICES,
  InvalidInput,
  MAX_NAME,
  MAX_EMAIL,
  MAX_BODY,
  COMMENT_STATUSES,
  DONE_STATUS,
  normaliseCommentStatus,
  validCommentStatus,
  browserOf,
  osOf,
  describeEnv,
  mentionablePeople,
  resolveMentions,
  MAX_MENTIONS,
  stripTracking,
  publicPerson,
  validateLabel,
  labelNamed,
  MAX_LABEL,
} from '../lib/reviews.js';

/* ---------------- Tokens ---------------- */

test('minted tokens are unique and pass the shape check', () => {
  const seen = new Set();
  for (let i = 0; i < 200; i++) {
    const t = newReviewToken();
    assert.ok(looksLikeToken(t), `${t} should be a well-formed token`);
    seen.add(t);
  }
  assert.equal(seen.size, 200, 'no two tokens may collide');
});

test('looksLikeToken rejects anything that is not a full token', () => {
  const bad = [
    '', null, undefined, 42, 'rvw_', 'rvw_short',
    'stk_' + 'a'.repeat(32),                 // right length, wrong prefix
    'rvw_' + 'a'.repeat(31),                 // one character short
    'rvw_' + 'a'.repeat(33),                 // one too long
    'rvw_' + 'a'.repeat(31) + '/',           // base64, not base64url
    'rvw_' + 'a'.repeat(31) + '+',
    '../../etc/passwd',
  ];
  for (const t of bad) assert.equal(looksLikeToken(t), false, `${t} must not pass`);
});

test('tokenMatches compares exactly, and never matches an empty token', () => {
  const t = newReviewToken();
  assert.equal(tokenMatches(t, t), true);
  // The replacement has to differ from what was there: a token whose last
  // character happened to be the one chosen would be unchanged, and this
  // assertion would fail about one run in sixty.
  const differsInLastChar = t.slice(0, -1) + (t.endsWith('X') ? 'Y' : 'X');
  assert.equal(tokenMatches(t, differsInLastChar), false);
  assert.equal(tokenMatches(t, t + 'x'), false, 'a prefix must not match');
  assert.equal(tokenMatches('', ''), false, 'two empty strings are not a match');
  assert.equal(tokenMatches(null, undefined), false);
});

/* ---------------- Status ---------------- */

const REVIEW = { status: 'open', revoked: 0, deadline: null };
const AT = (iso) => new Date(iso);

test('effectiveStatus reports what the review is actually doing', () => {
  assert.equal(effectiveStatus({ ...REVIEW }), 'open');
  assert.equal(effectiveStatus({ ...REVIEW, status: 'paused' }), 'paused');
  assert.equal(effectiveStatus({ ...REVIEW, status: 'closed' }), 'closed');
  assert.equal(effectiveStatus(null), 'closed', 'no review is not a commentable one');
});

test('a passed deadline stops comments without anybody closing the review', () => {
  const review = { ...REVIEW, deadline: '2026-03-01T00:00:00.000Z' };
  assert.equal(effectiveStatus(review, AT('2026-02-28T23:59:00.000Z')), 'open');
  assert.equal(effectiveStatus(review, AT('2026-03-01T00:01:00.000Z')), 'expired');
  assert.equal(canComment(review, AT('2026-03-01T00:01:00.000Z')), false);
});

// Revoking is gone and nothing writes the column any more, but a row from when
// it existed must not come back to life as an open review.
test('a row left revoked by the old feature reads as closed, whatever else it says', () => {
  const review = { status: 'open', revoked: 1, deadline: '2099-01-01T00:00:00.000Z' };
  assert.equal(effectiveStatus(review), 'closed');
});

test('an unparseable deadline is ignored rather than locking the review', () => {
  assert.equal(effectiveStatus({ ...REVIEW, deadline: 'next Tuesday-ish' }), 'open');
});

test('every non-commentable state explains itself', () => {
  for (const state of ['paused', 'expired', 'closed']) {
    assert.ok(statusReason(state).length > 10, `${state} needs a reason a reviewer can read`);
  }
  assert.equal(statusReason('open'), '', 'nothing to explain when you may comment');
});

/* ---------------- Validation ---------------- */

test('validateUrl accepts http and https and normalises', () => {
  assert.equal(validateUrl('  https://example.com/a  '), 'https://example.com/a');
  assert.equal(validateUrl('http://example.com'), 'http://example.com/');
});

test('validateUrl refuses schemes that would become an XSS sink on the review page', () => {
  // This value ends up in an iframe src and an <a href>, so nothing but
  // http(s) may ever get through.
  for (const bad of [
    'javascript:alert(1)',
    'JavaScript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'file:///etc/passwd',
    'vbscript:msgbox',
    'about:blank',
  ]) {
    assert.throws(() => validateUrl(bad), InvalidInput, `${bad} must be refused`);
  }
});

test('validateUrl refuses what is not a URL at all', () => {
  for (const bad of ['', '   ', null, undefined, 'example.com', '//example.com']) {
    assert.throws(() => validateUrl(bad), InvalidInput);
  }
});

test('validateDeadline is optional, ISO on the way out, and never in the past', () => {
  const now = AT('2026-06-01T12:00:00.000Z');
  assert.equal(validateDeadline('', now), null);
  assert.equal(validateDeadline(null, now), null);
  assert.equal(validateDeadline('2026-06-10', now), '2026-06-10T00:00:00.000Z');
  assert.throws(() => validateDeadline('2026-05-01', now), InvalidInput);
  assert.throws(() => validateDeadline('whenever', now), InvalidInput);
});

test('an untitled review is named after the page rather than refused', () => {
  const r = validateReview({ url: 'https://www.example.com/shop/bags/' });
  assert.equal(r.title, 'example.com/shop/bags');
  assert.equal(r.deadline, null);
  assert.equal(r.viewportW, deviceWidth('desktop'), 'desktop is the default width');
});

test('validateReview keeps a given title and resolves the device to a width', () => {
  const r = validateReview({ url: 'https://example.com', title: '  Homepage  ', device: 'phone' });
  assert.equal(r.title, 'Homepage');
  assert.equal(r.viewportW, deviceWidth('phone'));
});

test('an unknown device falls back to desktop instead of storing a nonsense width', () => {
  assert.equal(isDevice('watch'), false);
  assert.equal(validateReview({ url: 'https://example.com', device: 'watch' }).viewportW, 1440);
});

/* ---------------- Pins ---------------- */

test('normalisePin clamps to the page rather than dropping the comment', () => {
  const pin = normalisePin({ xPct: 1.4, yPx: 99999, pageHeight: 3000, device: 'desktop' });
  assert.equal(pin.xPct, 1);
  assert.equal(pin.yPx, 3000);

  const low = normalisePin({ xPct: -0.3, yPx: -20, pageHeight: 3000, device: 'desktop' });
  assert.equal(low.xPct, 0);
  assert.equal(low.yPx, 0);
});

test('normalisePin leaves the Y alone when the page height is unknown', () => {
  const pin = normalisePin({ xPct: 0.5, yPx: 12000, pageHeight: null, device: 'desktop' });
  assert.equal(pin.yPx, 12000);
});

test('a comment with no coordinates is a comment on the page, not an error', () => {
  for (const input of [{}, { xPct: 'x', yPx: 2 }, { xPct: 0.5 }, { xPct: NaN, yPx: NaN }]) {
    const pin = normalisePin(input);
    assert.equal(pin.xPct, null);
    assert.equal(pin.yPx, null);
  }
});

/* ---------------- Comments ---------------- */

const LABELS = [{ name: 'Bug', colour: '#b81e38' }, { name: 'Copy', colour: '#a35a15' }];

// Who left it. Both halves are required, so every comment built here needs
// them; spread rather than repeated so a third required field does not mean
// editing a dozen call sites.
const WHO = { authorName: 'A', authorEmail: 'a@example.com' };

test('normaliseComment keeps what was asked for and nothing else', () => {
  const c = normaliseComment(
    {
      authorName: '  Priya  ',
      authorEmail: '  Priya@Example.COM ',
      body: 'The  price\n\n\n\nis wrong   ',
      xPct: 0.25,
      yPx: 800,
      device: 'phone',
      label: 'Bug',
      // Not part of the shape — must not survive into the row.
      status: 'resolved',
      authorUser: 1,
      ip: '10.0.0.1',
    },
    { pageHeight: 4000, labels: LABELS }
  );

  assert.equal(c.authorName, 'Priya', 'name is collapsed and trimmed');
  // Lowercased as well as trimmed: the same person typing it with a capital
  // next week is the same person, and two spellings would read as two.
  assert.equal(c.authorEmail, 'priya@example.com', 'email is trimmed and lowercased');
  // A name is a label and is collapsed to one line; a body is prose and keeps
  // the author's own spacing. Only trailing whitespace and runs of blank lines
  // go — nobody meant those.
  assert.equal(c.body, 'The  price\n\nis wrong', 'body keeps its lines and its spacing');
  assert.equal(c.label, 'Bug');
  assert.equal(c.device, 'phone');
  assert.equal(c.viewportW, deviceWidth('phone'));
  assert.deepEqual(Object.keys(c).sort(), [
    'authorEmail', 'authorName', 'body', 'device', 'label', 'parentId', 'path', 'screenH',
    'screenW', 'viewportW', 'xPct', 'yPx',
  ]);
  // The status a caller asked for is still not one of them. Where a comment
  // has got to is decided by the status endpoint, never by whoever posted it —
  // otherwise a guest could file their own feedback as already resolved.
  assert.equal('status' in c, false, 'a posted comment cannot choose its own status');
  assert.equal('assignee' in c, false, 'nor who is going to deal with it');
});

test('the reviewer’s own window is kept, and only when it is a real one', () => {
  const at = (extra) =>
    normaliseComment({ ...WHO, body: 'x', ...extra }, { labels: LABELS });

  const real = at({ screenW: 1613, screenH: 885 });
  assert.equal(real.screenW, 1613);
  assert.equal(real.screenH, 885);

  // Rounded rather than refused: a browser on a zoomed page reports fractions,
  // and half a pixel is not a reason to lose the size.
  assert.equal(at({ screenW: 1512.5, screenH: 982.4 }).screenW, 1513);

  // Everything else is dropped in one piece. Half a size is not a size, so a
  // width with no height leaves both null rather than a row that reads 1613x0.
  for (const bad of [
    {},
    { screenW: 1613 },
    { screenH: 885 },
    { screenW: 0, screenH: 0 },
    { screenW: -5, screenH: 900 },
    { screenW: 'wide', screenH: 'tall' },
    { screenW: 1e9, screenH: 1e9 },
  ]) {
    const c = at(bad);
    assert.equal(c.screenW, null, JSON.stringify(bad));
    assert.equal(c.screenH, null, JSON.stringify(bad));
  }
});

test('normaliseComment requires a name, an email and a body', () => {
  assert.throws(() => normaliseComment({ ...WHO }, { labels: LABELS }), InvalidInput);
  assert.throws(
    () => normaliseComment({ authorEmail: WHO.authorEmail, body: 'x' }, { labels: LABELS }),
    InvalidInput
  );
  assert.throws(
    () => normaliseComment({ authorName: 'A', body: 'x' }, { labels: LABELS }),
    InvalidInput
  );
  assert.throws(
    () => normaliseComment({ authorName: '   ', authorEmail: '  ', body: '  ' }),
    InvalidInput
  );
});

// The address is how anybody gets back to the person who left the feedback, so
// a typo in it is worth catching at the boundary rather than discovering when
// somebody tries to reply to it.
test('normaliseComment refuses an address that is not one', () => {
  for (const bad of ['priya', 'priya@', '@example.com', 'priya@example', 'a b@example.com',
    'two@@example.com', 'priya @example.com']) {
    assert.throws(
      () => normaliseComment({ authorName: 'A', authorEmail: bad, body: 'x' }),
      InvalidInput,
      `${bad} should not pass as an address`
    );
  }
  // Nothing stricter than that, on purpose: these are all real shapes, and
  // rejecting one would lose a comment for a reviewer who typed it correctly.
  for (const ok of ['a@b.co', 'first.last@sub.domain.example', 'a+tag@example.com',
    "o'brien@example.com", 'PRIYA@EXAMPLE.COM']) {
    assert.ok(normaliseComment({ authorName: 'A', authorEmail: ok, body: 'x' }), ok);
  }
});

test('validateEmail says which field it is complaining about', () => {
  assert.equal(validateEmail(' A@B.com '), 'a@b.com');
  assert.throws(() => validateEmail('', 'Your email'), /Your email is required/);
  assert.throws(() => validateEmail('nope', 'Your email'), /valid email address/);
});

test('normaliseComment refuses input past the stored limits', () => {
  assert.throws(
    () => normaliseComment({ ...WHO, authorName: 'a'.repeat(MAX_NAME + 1), body: 'x' }),
    InvalidInput
  );
  assert.throws(
    () => normaliseComment({ ...WHO, body: 'x'.repeat(MAX_BODY + 1) }),
    InvalidInput
  );
  // A long address is still refused by length before its shape is judged, so
  // the complaint says what is actually wrong with it.
  const longEmail = 'a'.repeat(MAX_EMAIL) + '@example.com';
  assert.throws(
    () => normaliseComment({ ...WHO, authorEmail: longEmail, body: 'x' }),
    /characters or fewer/
  );
  // Exactly at the limit is fine — an off-by-one here rejects real feedback.
  assert.ok(
    normaliseComment({
      ...WHO,
      authorName: 'a'.repeat(MAX_NAME),
      authorEmail: 'a'.repeat(MAX_EMAIL - '@example.com'.length) + '@example.com',
      body: 'x'.repeat(MAX_BODY),
    })
  );
});

test('an unrecognised label is dropped, not treated as a failure', () => {
  const c = normaliseComment(
    { ...WHO, body: 'b', label: 'Deleted last week' },
    { labels: LABELS }
  );
  assert.equal(c.label, null, 'losing a tag beats losing the comment');
});

test('a reply inherits its parent thread instead of planting a second pin', () => {
  const c = normaliseComment(
    { ...WHO, body: 'agreed', parentId: 7, xPct: 0.9, yPx: 100, device: 'phone' },
    { pageHeight: 2000, labels: LABELS }
  );
  assert.equal(c.parentId, 7);
  assert.equal(c.xPct, null);
  assert.equal(c.yPx, null);
  assert.equal(c.viewportW, null);
});

test('a non-integer parentId is not a reply', () => {
  for (const parentId of ['3', 3.5, null, undefined, {}]) {
    assert.equal(normaliseComment({ ...WHO, body: 'b', parentId }).parentId, null);
  }
});

/* ---------------- What a guest may see ---------------- */

// This is the whole risk of having an unauthenticated endpoint, so it is
// asserted as an exact key set: a column added to `reviews` later cannot start
// leaking through here without this test failing.
test('publicReview answers with an allow-list and never the internals', () => {
  const row = {
    id: 12,
    site_id: 3,
    run_id: 44,
    token: newReviewToken(),
    title: 'Homepage',
    url: 'https://example.com/',
    status: 'open',
    deadline: null,
    capture_mode: 'iframe',
    frame_reason: 'Header check failed',
    page_height: 5200,
    viewport_w: 1440,
    captured_at: '2026-06-01T10:00:00.000Z',
    created_by: 1,
    created_at: '2026-06-01T09:00:00.000Z',
    revoked: 0,
    site_name: 'Timeless',
    comment_count: 1,
    open_count: 1,
  };

  const out = publicReview(row, [], { labels: LABELS });

  assert.deepEqual(Object.keys(out).sort(), [
    'assignees', 'canBrowse', 'canComment', 'canManage', 'captures', 'comments', 'deadline',
    'devices', 'entryPath', 'labels', 'people', 'reason', 'status', 'statuses', 'title', 'url',
    'viewportW',
  ]);
  for (const leak of ['id', 'site_id', 'run_id', 'token', 'created_by', 'site_name', 'frame_reason']) {
    assert.equal(leak in out, false, `${leak} must not reach a guest`);
  }
  assert.equal(out.canComment, true);
  assert.equal(out.canManage, false, 'a guest is not offered the manage controls');
});

// The one list on the payload that is not about the review at all — it is the
// staff roster, and the link is not a credential for that.
test('the people a comment can be handed to are staff-only', () => {
  const row = { status: 'open', revoked: 0, title: 't', url: 'https://e.test/', viewport_w: 1440 };
  const who = ['priya', 'sam'];

  assert.deepEqual(publicReview(row, [], { assignees: who }).assignees, [], 'not for a guest');
  assert.deepEqual(
    publicReview(row, [], { assignees: who, canManage: true }).assignees,
    who,
    'offered to somebody signed in'
  );
});

/* ---------------- Per-page, per-device captures ---------------- */

const CAPTURE_ROW = {
  status: 'open', revoked: 0, title: 't', url: 'https://e.test/',
  viewport_w: 1440, deadline: null,
};

// A review is a whole site: the reviewer browses it and comments wherever they
// got to, so a capture is one page at one width. The widths are a fixed list;
// the pages are whatever anyone commented on, so they are reported separately.

test('every offered width is listed, whatever has been captured', () => {
  const out = publicReview(CAPTURE_ROW, [], {
    captures: [
      { device: 'desktop', path: '/', width: 1440, mode: 'shot', page_height: 5200, has_shot: 1, captured_at: 'x' },
    ],
  });

  assert.equal(out.devices.length, DEVICES.length, 'the switcher needs every width');
  // A width carries what a width *is* — never what has been captured at it,
  // which is in `captures` and is per page besides.
  for (const d of out.devices) {
    assert.deepEqual(
      Object.keys(d).sort().filter((k) => k !== 'fluid'),
      ['key', 'label', 'width'],
      'a width is a width — what exists for it is in captures'
    );
  }

  // `fluid` says the width is a floor rather than a column, which is what lets
  // browsing hand the frame the whole window. Carried per width rather than
  // inferred from the widest, so that offering a wider one does not take it off
  // the ones that had it.
  const fluidKeys = out.devices.filter((d) => d.fluid).map((d) => d.key);
  assert.deepEqual(fluidKeys, ['wide', 'desktop'], 'the full-size widths browse fluid');
  assert.ok(
    out.devices.filter((d) => !d.fluid).every((d) => d.width < 1440),
    'a narrow width is shown at exactly the size it stands for'
  );
});

test('a capture is reported per page as well as per width', () => {
  const out = publicReview(CAPTURE_ROW, [], {
    captures: [
      { device: 'desktop', path: '/', width: 1440, mode: 'iframe', page_height: 3000, has_shot: 1, captured_at: 'a' },
      { device: 'desktop', path: '/sofas?page=2', width: 1440, mode: 'iframe', page_height: 9000, has_shot: 1, captured_at: 'b' },
      { device: 'phone', path: '/sofas?page=2', width: 390, mode: 'shot', page_height: 12000, has_shot: 1, captured_at: 'c' },
    ],
  });

  const at = (device, path) => out.captures.find((c) => c.device === device && c.path === path);
  assert.equal(out.captures.length, 3);
  assert.equal(at('desktop', '/').pageHeight, 3000);
  // The same page is a different height at a different width, and a pin's Y is
  // an offset down the document — so each has to carry its own.
  assert.equal(at('desktop', '/sofas?page=2').pageHeight, 9000);
  assert.equal(at('phone', '/sofas?page=2').pageHeight, 12000);
  assert.equal(at('phone', '/'), undefined, 'the phone has not been asked for the home page');
});

test('a capture with a height but no image is not ready to comment on', () => {
  // The shape left by reviews captured before an image was stored for framable
  // sites. Commenting happens on the image, so this has to be taken again —
  // reporting it ready would leave the reviewer on a spinner forever.
  const out = publicReview(CAPTURE_ROW, [], {
    captures: [
      { device: 'desktop', path: '/', width: 1440, mode: 'iframe', page_height: 3000, has_shot: 0, captured_at: 'x' },
    ],
  });
  assert.equal(out.captures[0].ready, false, 'no image means not ready');
  assert.equal(out.canBrowse, true, 'the site can still be browsed live, though');
});

test('a capture taken at a width that width no longer means is not ready', () => {
  // Widths move: Tablet was 820 and is now 991. The frame is sized from DEVICES,
  // not from the stored picture, so an 820px capture would be stretched across a
  // 991px frame — a blurred page, with pin coordinates describing a rendering
  // nobody is looking at. Re-shooting is the only honest answer, and "not ready"
  // is how the page already asks for one.
  const stale = publicReview(CAPTURE_ROW, [], {
    captures: [
      { device: 'tablet', path: '/', width: 820, mode: 'shot', page_height: 3000, has_shot: 1, captured_at: 'x' },
    ],
  });
  assert.equal(stale.captures[0].ready, false, 'taken at a width that has moved');

  const current = publicReview(CAPTURE_ROW, [], {
    captures: [
      { device: 'tablet', path: '/', width: deviceWidth('tablet'), mode: 'shot', page_height: 3000, has_shot: 1, captured_at: 'x' },
    ],
  });
  assert.equal(current.captures[0].ready, true, 'taken at the width it is shown at');
});

test('browsability is a fact about the site, not about one of its pages', () => {
  // Framing is answered by the site's headers, so it is asked once — on the
  // page the review opens on — rather than per page a reviewer wanders onto.
  const out = publicReview(CAPTURE_ROW, [], {
    captures: [
      { device: 'desktop', path: '/deep', width: 1440, mode: 'shot', page_height: 10, has_shot: 1, captured_at: 'b' },
      { device: 'desktop', path: '/', width: 1440, mode: 'iframe', page_height: 10, has_shot: 1, captured_at: 'a' },
    ],
  });
  assert.equal(out.canBrowse, true);
});

test('a review with no captures at all has none to report', () => {
  const out = publicReview(CAPTURE_ROW, []);
  assert.equal(out.devices.length, DEVICES.length);
  assert.deepEqual(out.captures, []);
  assert.equal(out.canBrowse, false);
});

test('a capture for a width that is not offered is ignored', () => {
  // Bounds the work: only the three known widths can ever be shown, so a stray
  // row cannot add a fourth capture to the list.
  const out = publicReview(CAPTURE_ROW, [], {
    captures: [{ device: 'watch', width: 200, mode: 'shot', page_height: 900, captured_at: 'x' }],
  });
  assert.equal(out.devices.length, DEVICES.length);
  assert.equal(out.devices.some((d) => d.key === 'watch'), false);
});

test('canManage is only set when the caller was resolved to a signed-in user', () => {
  const row = { status: 'open', revoked: 0, title: 't', url: 'https://e.test/',
                capture_mode: 'iframe', page_height: 10, viewport_w: 1440 };
  assert.equal(publicReview(row, []).canManage, false, 'absent means no');
  assert.equal(publicReview(row, [], { canManage: null }).canManage, false);
  assert.equal(publicReview(row, [], { canManage: { id: 1 } }).canManage, true, 'coerced to a boolean');
});

test('publicReview hands a guest the reason it cannot comment', () => {
  const row = { status: 'paused', revoked: 0, deadline: null, title: 't', url: 'https://e.test/',
                capture_mode: 'shot', page_height: 10, viewport_w: 1440 };
  const out = publicReview(row, []);
  assert.equal(out.canComment, false);
  assert.equal(out.status, 'paused');
  assert.ok(out.reason.length > 10);
});

test('publicReview strips the reviewer IP off every comment', () => {
  const out = publicReview(
    { status: 'open', revoked: 0, title: 't', url: 'https://e.test/', capture_mode: 'shot',
      page_height: 10, viewport_w: 1440 },
    [{ id: 1, review_id: 1, author_name: 'A', body: 'b', status: 'open',
       created_at: '2026-06-01T00:00:00.000Z', ip: '203.0.113.9', x_pct: 0.5, y_px: 20 }]
  );
  assert.equal(out.comments.length, 1);
  assert.equal('ip' in out.comments[0], false);
  assert.equal(out.comments[0].author, 'A');
});

/* ---------------- Share links ---------------- */

// Extensionless on purpose: pages are addressed as /review, not /review.html.
// Links handed out under the old scheme still work — server.js redirects
// /review.html?t=… here — but a link created now is the clean one.
test('shareUrl builds a link off the request origin and escapes the token', () => {
  assert.equal(
    shareUrl('http://localhost:3000/', 'rvw_abc'),
    'http://localhost:3000/review?t=rvw_abc'
  );
  assert.ok(shareUrl('https://qa.example.com', 'a b').endsWith('t=a%20b'));
  // The link must not carry a file extension — that is the whole point of it.
  assert.ok(!shareUrl('http://localhost:3000', 'rvw_abc').includes('.html'));
});

/* ---------------- Guest rate limiting ---------------- */

test('comment posting is capped per key and recovers after the window', () => {
  resetCommentRate();
  const key = 'review-1:203.0.113.4';
  let allowed = 0;
  for (let i = 0; i < 200; i++) if (checkCommentRate(key).allowed) allowed++;
  assert.equal(allowed, 40, 'the cap is what stops a script filling the table');

  const blocked = checkCommentRate(key);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSec > 0, 'a caller must be told when to come back');

  // Well past the window: the counter resets rather than locking the address out
  // of every future review.
  assert.equal(checkCommentRate(key, Date.now() + 11 * 60 * 1000).allowed, true);
});

test('the cap is per review and address, so one reviewer cannot mute another', () => {
  resetCommentRate();
  for (let i = 0; i < 40; i++) checkCommentRate('review-1:198.51.100.1');
  assert.equal(checkCommentRate('review-1:198.51.100.1').allowed, false);
  assert.equal(checkCommentRate('review-1:198.51.100.2').allowed, true, 'a different reviewer');
  assert.equal(checkCommentRate('review-2:198.51.100.1').allowed, true, 'a different review');
});


/* ---------------- Which page a comment is on ---------------- */

// The path is the only part of a page's address that comes from the browser —
// the origin always comes from the review — so this is where a value from
// outside is made safe to store and to capture.

test('a path is kept exactly, query and all', () => {
  assert.equal(normalisePath('/chesterfield-sofas'), '/chesterfield-sofas');
  // Two searches are two pages to look at. Folding them together would show a
  // pin left on one over the top of the other.
  assert.equal(normalisePath('/search?q=sofa'), '/search?q=sofa');
  assert.equal(normalisePath('/us/'), '/us/', 'a trailing slash belongs to the site, not to us');
});

test('nothing at all is the page the review opens on', () => {
  for (const v of ['', '   ', null, undefined]) assert.equal(normalisePath(v), ENTRY_PATH);
});

test('a fragment is the same page', () => {
  // It never reaches the server, so capturing it twice would be capturing the
  // same page twice.
  assert.equal(normalisePath('/about#team'), '/about');
  assert.equal(normalisePath('#top'), ENTRY_PATH);
});

test('a path cannot name a host', () => {
  // The one thing this must not allow: a capture pointed at somebody else's
  // server. An absolute URL keeps only its path, and a protocol-relative one is
  // read as the path it looks like rather than as a host.
  assert.equal(normalisePath('https://evil.test/x?y=1'), '/x?y=1');
  assert.equal(normalisePath('//evil.test/x'), '/evil.test/x');
  assert.equal(normalisePath('http://evil.test'), '/');
  assert.equal(normalisePath('javascript:alert(1)'), ENTRY_PATH, 'not a URL with a path');
});

test('a path is always rooted', () => {
  assert.equal(normalisePath('sofas'), '/sofas');
  assert.equal(normalisePath('///sofas'), '/sofas');
});

test('an absurdly long path is refused rather than stored', () => {
  assert.equal(normalisePath('/' + 'a'.repeat(MAX_PATH)), ENTRY_PATH);
  assert.equal(normalisePath('/' + 'a'.repeat(MAX_PATH - 2)).length, MAX_PATH - 1);
});

test('a reply belongs to its parent page, not to one of its own', () => {
  const reply = normaliseComment(
    { ...WHO, body: 'agreed', parentId: 7, path: '/somewhere-else' },
    { labels: LABELS }
  );
  assert.equal(reply.path, null, 'a thread is one place on one page');
  const top = normaliseComment(
    { ...WHO, body: 'here', xPct: 0.5, yPx: 10, path: '/sofas' },
    { labels: LABELS }
  );
  assert.equal(top.path, '/sofas');
});

test('a comment carries the page it was left on out to the guest', () => {
  assert.equal(publicComment({ id: 1, path: '/sofas' }).path, '/sofas');
  assert.equal(publicComment({ id: 1 }).path, null, 'a reply has none of its own');
});

// Anyone holding the share link can read this, and a forwarded review must not
// hand over the address of everybody who has commented on it. The backoffice
// route adds it on top; this is the thing that must never grow one.
test('a reviewer email never reaches a guest', () => {
  const out = publicComment({
    id: 1,
    author_name: 'Priya',
    author_email: 'priya@example.com',
    body: 'x',
    status: 'open',
    created_at: '2026-01-01T00:00:00.000Z',
  });
  assert.equal('email' in out, false, 'publicComment must not publish the address');
  assert.equal(
    JSON.stringify(out).includes('priya@example.com'),
    false,
    'nor under any other key'
  );
});

// Nor the user-agent, which is the other thing the row holds that the person
// did not choose to publish. What goes out is the summary made from it.
test('the raw user-agent stays on the server; only the summary leaves', () => {
  const ua =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36';
  const out = publicComment({ id: 1, body: 'x', user_agent: ua, screen_w: 1613, screen_h: 885 });

  assert.deepEqual(out.env, { browser: 'Chrome 152', os: 'Windows', screen: '1613x885' });
  assert.equal(JSON.stringify(out).includes('AppleWebKit'), false, 'the header itself must not');
});

/* ---------------- Where the comment was left ---------------- */

test('a browser is named from the part of its user-agent that means it', () => {
  const at = (ua) => browserOf(ua);
  // Every one of these also says "Chrome", and Chrome also says "Safari", so
  // the order the patterns are tried in is the whole of this test.
  assert.equal(at('… Chrome/152.0.0.0 Safari/537.36 Edg/152.0.0.0'), 'Edge 152');
  assert.equal(at('… Chrome/121.0.0.0 Safari/537.36 OPR/107.0.0.0'), 'Opera 107');
  assert.equal(at('… SamsungBrowser/23.0 Chrome/115.0.0.0 Safari/537.36'), 'Samsung Internet 23');
  assert.equal(at('… Chrome/152.0.0.0 Safari/537.36'), 'Chrome 152');
  assert.equal(at('Mozilla/5.0 (X11; Linux x86_64; rv:126.0) Gecko/20100101 Firefox/126.0'), 'Firefox 126');
  // Safari's own version is in `Version/`. The `Safari/` number is the engine
  // build — reading that would report Safari 605.
  assert.equal(
    at('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15'),
    'Safari 17'
  );
  assert.equal(at('curl/8.5.0'), null, 'something unrecognised is null, not a guess');
  assert.equal(at(''), null);
  assert.equal(at(undefined), null);
});

test('Windows 10 and 11 are reported as Windows, because they cannot be told apart', () => {
  // Both send NT 10.0. Printing a number here would be wrong on every machine
  // sold since 2021, and nothing acts on the difference anyway.
  assert.equal(osOf('… (Windows NT 10.0; Win64; x64) …'), 'Windows');
  assert.equal(osOf('… (Windows NT 6.1) …'), 'Windows 7');
  assert.equal(osOf('… (Macintosh; Intel Mac OS X 10_15_7) …'), 'macOS');
  assert.equal(osOf('… (iPhone; CPU iPhone OS 17_4 like Mac OS X) …'), 'iOS 17.4');
  assert.equal(osOf('… (Linux; Android 14; Pixel 8) …'), 'Android 14');
  assert.equal(osOf('… (X11; CrOS x86_64 14541.0.0) …'), 'ChromeOS');
  assert.equal(osOf('… (X11; Linux x86_64) …'), 'Linux');
  assert.equal(osOf('who knows'), null);
});

test('nothing worth saying means no line at all, not an empty one', () => {
  assert.equal(describeEnv({}), null);
  assert.equal(describeEnv({ userAgent: 'curl/8.5.0' }), null);
  // One part is enough for a line. The page prints whichever parts it got.
  assert.deepEqual(describeEnv({ screenW: 390, screenH: 844 }), {
    browser: null,
    os: null,
    screen: '390x844',
  });
});

/* ---------------- How far a comment has got ---------------- */

test('a status the app does not know reads as active rather than vanishing', () => {
  // A comment nobody can file is still a comment somebody has to deal with.
  // Hiding it behind a filter that matches nothing is the worse failure.
  assert.equal(normaliseCommentStatus('in_review'), 'in_review');
  assert.equal(normaliseCommentStatus('open'), 'active', 'the old name for the same state');
  assert.equal(normaliseCommentStatus('nonsense'), 'active');
  assert.equal(normaliseCommentStatus(null), 'active');
  assert.equal(publicComment({ id: 1, status: 'open' }).status, 'active');
});

test('a write refuses a status it does not know, rather than quietly filing it', () => {
  for (const s of COMMENT_STATUSES) assert.equal(validCommentStatus(s.key), s.key);
  // Still accepted from a page built before there were four of these; it names
  // the same state, so it is translated rather than turned away.
  assert.equal(validCommentStatus('open'), 'active');
  assert.equal(validCommentStatus('resolvd'), null, 'a typo is not a status');
  assert.equal(validCommentStatus(''), null);
  assert.equal(validCommentStatus(undefined), null);
});

/* ---------------- Tracking parameters ----------------
   The query normally counts: two searches are two pages. These are the
   exception, and getting it wrong is not cosmetic — see the note above
   TRACKING_PARAMS for the review it broke. */

test('a tracking parameter is not part of which page you are on', () => {
  // Google's cross-domain linker, appended by the site to its own links with a
  // different value every navigation. This exact string came off a live review.
  assert.equal(
    normalisePath('/ottoman-beds?_gl=1*1hb5fuw*_gcl_au*MTQ1MjIwNjg5LjE3OTAwNzM4MTk.'),
    '/ottoman-beds'
  );
  assert.equal(normalisePath('/?_gl=1*1ukpwym*_gcl_au*MTQ1'), '/');
  // Two visits to one page must land on one path, or the pins left on the
  // first visit are filed under a spelling the second never asks for.
  assert.equal(normalisePath('/p?_gl=aaa'), normalisePath('/p?_gl=bbb'));
});

test('every family of them, and the utm_ prefix', () => {
  for (const p of ['gclid', 'fbclid', 'msclkid', 'mc_cid', '_hsenc', 'igshid', 'yclid']) {
    assert.equal(normalisePath(`/a?${p}=x`), '/a', p);
  }
  assert.equal(normalisePath('/a?utm_source=mail&utm_medium=email&utm_campaign=x'), '/a');
  // Case-insensitively: a site is free to spell its own query keys however.
  assert.equal(normalisePath('/a?_GL=x&UTM_Source=y'), '/a');
});

test('a real parameter is still the page, and keeps its place', () => {
  // The whole risk of this feature is over-reach: drop a real one and two
  // different pages silently become the same page, which would put one page's
  // comments on another.
  assert.equal(normalisePath('/search?q=sofa'), '/search?q=sofa');
  assert.notEqual(normalisePath('/search?q=sofa'), normalisePath('/search?q=chair'));
  assert.equal(normalisePath('/sofas?q=leather&_gl=x&page=2'), '/sofas?q=leather&page=2');
  // Nothing left means no query at all, not a dangling '?'.
  assert.equal(normalisePath('/a?_gl=x'), '/a');
  assert.equal(stripTracking('?'), '');
  assert.equal(stripTracking(''), '');
});

test('it applies however the path arrived', () => {
  // A path, or an absolute URL that normalisePath unpicks, or a review's own
  // URL — all three reach the same place.
  assert.equal(normalisePath('https://shop.test/x?_gl=1&keep=2'), '/x?keep=2');
  assert.equal(entryPathOf('https://shop.test/sofas?_gl=1*abc'), '/sofas');
});

/* ---------------- Adding to the vocabulary ---------------- */

test('a label colour is only ever six hex digits', () => {
  // This value is written into a style attribute on a page anyone holding the
  // link can open, so it is checked rather than tidied.
  assert.equal(validateLabel({ name: 'Copy', colour: '#FF8800' }).colour, '#ff8800');
  for (const bad of ['red', '#ff', '#gggggg', 'javascript:alert(1)', '#fff;color:red', 'url(x)']) {
    assert.throws(() => validateLabel({ name: 'x', colour: bad }), InvalidInput, bad);
  }
});

test('a label needs a name, and a colour is optional', () => {
  assert.equal(validateLabel({ name: '  Needs  copy  ' }).name, 'Needs copy');
  assert.equal(validateLabel({ name: 'x' }).colour, '#bfa660', 'the stored default');
  assert.equal(validateLabel({ name: 'x' }, { fallback: '#123456' }).colour, '#123456');
  assert.throws(() => validateLabel({ name: '   ' }), InvalidInput);
  assert.throws(() => validateLabel({ name: 'x'.repeat(MAX_LABEL + 1) }), InvalidInput);
  assert.throws(() => validateLabel(null), InvalidInput);
});

test('a name already in the list is that label, not a second one', () => {
  // Otherwise the picker grows two entries that look identical, and a comment
  // tagged with one reads as untagged to anybody filtering on the other.
  const labels = [{ name: 'Copy', colour: '#111111' }, { name: 'Error', colour: '#222222' }];
  assert.equal(labelNamed(labels, 'copy')?.colour, '#111111', 'case does not make a new label');
  assert.equal(labelNamed(labels, '  Copy  ')?.colour, '#111111', 'nor does spacing');
  assert.equal(labelNamed(labels, 'Content'), null);
  assert.equal(labelNamed([], 'Copy'), null);
  assert.equal(labelNamed(null, 'Copy'), null);
});

/* ---------------- Mentions ---------------- */

const PEOPLE_IN = {
  users: [{ username: 'Govind', email: 'govind@example.com' }],
  reviewers: [
    { author_name: 'Saurav Pareek', author_email: 'saurav@one.test' },
    // Same name, different person. This is the case the whole design exists
    // for — see mentionablePeople.
    { author_name: 'Saurav Pareek', author_email: 'saurav@two.test' },
  ],
};

test('two people with one name are two people', () => {
  const people = mentionablePeople(PEOPLE_IN);
  const sauravs = people.filter((p) => p.name === 'Saurav Pareek');
  assert.equal(sauravs.length, 2);
  assert.notEqual(sauravs[0].id, sauravs[1].id, 'the address is what tells them apart');
});

test('an id is stable across calls and reveals nothing', () => {
  const once = mentionablePeople(PEOPLE_IN);
  const twice = mentionablePeople(PEOPLE_IN);
  assert.deepEqual(once.map((p) => p.id), twice.map((p) => p.id), 'same input, same ids');
  for (const p of once) {
    assert.match(p.id, /^[ur]:[0-9a-f]{16}$/);
    assert.equal(p.id.includes('@'), false, 'an id is never an address');
  }
});

test('somebody on the team who has also commented is offered once', () => {
  // Two rows describing one person. Offering both makes the picker read as
  // though the app cannot tell them apart — which is what three identical
  // "Govind" entries looked like.
  const people = mentionablePeople({
    users: [{ username: 'Govind', email: 'Govind@Example.com' }],
    reviewers: [
      // The same address, differently cased, as that account.
      { author_name: 'Govind', author_email: 'govind@example.com' },
      // A different Govind entirely. Two people, so two entries.
      { author_name: 'Govind', author_email: 'govind@elsewhere.test' },
    ],
  });
  assert.equal(people.length, 2);
  assert.equal(people[0].kind, 'user', 'the account wins — it is the one that can be assigned work');
  assert.equal(people[1].email, 'govind@elsewhere.test');
});

test('you are marked in your own list, so the picker can leave you out', () => {
  const input = {
    users: [
      { username: 'Govind', email: 'govind@example.com' },
      { username: 'Harsh', email: 'harsh@example.com' },
    ],
    reviewers: [{ author_name: 'Priya', author_email: 'priya@client.test' }],
  };

  // Signed in to the backoffice.
  const asGovind = mentionablePeople({ ...input, me: { username: 'Govind', email: 'govind@example.com' } });
  assert.deepEqual(
    asGovind.filter((p) => p.me).map((p) => p.name),
    ['Govind'],
    'exactly one entry is me'
  );

  // A reviewer who has proved their address, with no account at all.
  const asPriya = mentionablePeople({ ...input, me: { email: 'priya@client.test' } });
  assert.deepEqual(asPriya.filter((p) => p.me).map((p) => p.name), ['Priya']);

  // Nobody in particular — a guest where verification is off. Everyone stays.
  assert.equal(mentionablePeople(input).some((p) => p.me), false);
});

test('marking is by identity, not by name', () => {
  // Two people called Govind. Hiding "the one called Govind" would take the
  // other one out of the list as well, which is the bug the ids exist to avoid.
  const people = mentionablePeople({
    users: [{ username: 'Govind', email: 'govind@example.com' }],
    reviewers: [{ author_name: 'Govind', author_email: 'govind@elsewhere.test' }],
    me: { username: 'Govind', email: 'govind@example.com' },
  });
  assert.equal(people.length, 2);
  assert.deepEqual(people.map((p) => p.me), [true, false], 'only the account that is me');
});

test('being me travels to the page; being reachable does not', () => {
  const people = mentionablePeople({
    users: [{ username: 'Govind', email: 'govind@example.com' }],
    me: { username: 'Govind', email: 'govind@example.com' },
  });
  const out = publicPerson(people[0]);
  assert.deepEqual(Object.keys(out).sort(), ['id', 'kind', 'me', 'name']);
  assert.equal(out.me, true);
  assert.equal('email' in out, false);
});

test('a reviewer with no address on record still gets an id', () => {
  // Rows written before addresses were collected. They group by name, which
  // merges namesakes — the best that can be done with what was stored.
  const people = mentionablePeople({ reviewers: [{ author_name: 'Old Comment' }] });
  assert.equal(people.length, 1);
  assert.equal(people[0].kind, 'reviewer');
  assert.equal(people[0].email, null);
});

test('what a guest is told about a person is the name and nothing else', () => {
  // The same rule as publicComment: anyone holding the link reads this.
  const out = publicReview({ status: 'open', revoked: 0, title: 't', url: 'https://e.test/' }, [], {
    people: mentionablePeople(PEOPLE_IN),
  });
  assert.deepEqual(Object.keys(out.people[0]).sort(), ['id', 'kind', 'me', 'name']);
  assert.equal(
    JSON.stringify(out.people).includes('@'),
    false,
    'no address may travel, in any field'
  );
  // Staff *are* offered to guests — deliberately, unlike `assignees`.
  assert.ok(out.people.some((p) => p.kind === 'user'), 'the team can be mentioned by a client');
  assert.deepEqual(out.assignees, [], 'while assigning stays signed-in only');
});

test('a mention is resolved against what the review actually offers', () => {
  const people = mentionablePeople(PEOPLE_IN);
  const [first, second] = people;

  assert.deepEqual(
    resolveMentions([first.id, second.id], people).map((p) => p.id),
    [first.id, second.id]
  );
  // An id from another review, or one the page invented, reaches nobody.
  assert.deepEqual(resolveMentions(['u:0000000000000000'], people), []);
  assert.deepEqual(resolveMentions(['nonsense', first.id], people).map((p) => p.id), [first.id]);
  // Not an array at all, which is what a hand-made request sends.
  for (const junk of [null, undefined, 'x', 42, {}]) {
    assert.deepEqual(resolveMentions(junk, people), []);
  }
});

test('a repeated mention emails somebody once', () => {
  const people = mentionablePeople(PEOPLE_IN);
  const id = people[0].id;
  assert.equal(resolveMentions([id, id, id], people).length, 1);
});

test('there is a ceiling on how many people one comment can call', () => {
  // Otherwise a single comment is a mailing list.
  const many = Array.from({ length: 60 }, (_, i) => ({
    author_name: `Person ${i}`,
    author_email: `p${i}@example.test`,
  }));
  const people = mentionablePeople({ reviewers: many });
  assert.equal(resolveMentions(people.map((p) => p.id), people).length, MAX_MENTIONS);
});

test('the resolved mention carries the address, and publicComment does not', () => {
  const people = mentionablePeople(PEOPLE_IN);
  const picked = resolveMentions([people[0].id], people);
  assert.equal(picked[0].email, 'govind@example.com', 'the server needs somewhere to write');

  const out = publicComment({ id: 1, body: 'x' }, [], [
    { person_id: picked[0].id, name: picked[0].name, email: picked[0].email },
  ]);
  assert.deepEqual(out.mentions, [{ id: picked[0].id, name: 'Govind' }]);
  assert.equal(JSON.stringify(out).includes('govind@example.com'), false);
});

test('exactly one status means finished', () => {
  // Every outstanding-work count in the app is "not this one" — see
  // countOpenReviewComments and the open_count on a review row. A second
  // terminal status would have to be added to both by hand.
  assert.equal(COMMENT_STATUSES.some((s) => s.key === DONE_STATUS), true);
  assert.equal(COMMENT_STATUSES.at(-1).key, DONE_STATUS, 'and it is the end of the run');
});

test('a review of an inner page opens on that page, not on the home page', () => {
  // Otherwise "the review's page" would mean `/` and re-capturing a review of a
  // product page would shoot the shop's front door instead.
  assert.equal(entryPathOf('https://shop.test/sofas/chesterfield?c=2'), '/sofas/chesterfield?c=2');
  assert.equal(entryPathOf('https://shop.test/'), '/');
  assert.equal(entryPathOf('https://shop.test'), '/');
  assert.equal(entryPathOf('not a url'), ENTRY_PATH);

  const out = publicReview(
    { status: 'open', revoked: 0, title: 't', url: 'https://shop.test/sofas', viewport_w: 1440 },
    [],
    { captures: [{ device: 'desktop', path: '/sofas', width: 1440, mode: 'iframe', page_height: 10, has_shot: 1 }] }
  );
  assert.equal(out.entryPath, '/sofas');
  assert.equal(out.canBrowse, true, 'browsability is read off the review’s own page');
});
