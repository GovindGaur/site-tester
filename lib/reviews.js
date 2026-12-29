// Shareable page reviews: put a page in front of a client, let them pin
// comments straight onto it, and collect the feedback in one place.
//
// The rest of the app tests a site against rules. This is the other half of
// sign-off — the part no crawler can answer, because "the hero image is the
// wrong one" is not a defect a rule can describe. A review is a link, and the
// person you send it to needs no account here.
//
// Everything in this file is pure: token minting, validation of what a guest
// submitted, and deciding whether a review is still accepting comments. It is
// kept separate from the routes so the security-relevant decisions — is this
// token valid, may this comment be posted, what is a guest allowed to see —
// are testable without a server or a browser.
import { createHash, randomBytes, timingSafeEqual } from 'crypto';
import { takeFixedWindow } from './ratelimit.js';

/* ---------------- Tokens ---------------- */

export const TOKEN_PREFIX = 'rvw_';

// 24 bytes = 192 bits. The token *is* the credential for a review, so it has to
// be long enough that guessing is hopeless, and URL-safe because it travels as
// a path segment in a link somebody pastes into an email.
//
// Unlike a password, this is stored in plaintext: the app has to be able to
// show the link again after it was created, which a hash cannot do. What that
// costs is bounded on purpose — a leaked row is comment access to one page, not
// to the app — and every token is revocable.
export function newReviewToken() {
  return TOKEN_PREFIX + randomBytes(24).toString('base64url');
}

// Shape check before touching the database, so an obviously wrong path segment
// is rejected without a query.
export function looksLikeToken(token) {
  return typeof token === 'string' && /^rvw_[A-Za-z0-9_-]{32}$/.test(token);
}

// Constant-time compare of the presented token against the stored one, so a
// near-miss can't be narrowed down by timing. The lookup itself is by index,
// which is not constant time; this closes the comparison, which is the part an
// attacker can iterate on cheaply.
export function tokenMatches(presented, stored) {
  const a = Buffer.from(String(presented || ''), 'utf8');
  const b = Buffer.from(String(stored || ''), 'utf8');
  if (a.length !== b.length || a.length === 0) return false;
  return timingSafeEqual(a, b);
}

/* ---------------- Devices ---------------- */

// The widths a reviewer can switch between. Desktop down are the viewports the
// crawler already tests at, so a comment left "on mobile" is about the same
// rendering the mobile checks looked at.
//
// Wide is not one of those and is not meant to be: it exists because a reviewer
// on a 1920 monitor wants the page to fill their window, and the only way to
// fill it without magnifying a 1440px capture — which softens the very picture
// they are being asked to sign off — is to capture 1920px in the first place.
// It is offered rather than substituted: Desktop stays 1440, so every capture
// and every pin already stored against it still means what it meant.
//
// `fluid` says the width is a floor rather than a column. Browsing is live, so
// at these widths the frame is handed the whole window and the site lays itself
// out to it, exactly as it would for a visitor. The narrow widths are columns:
// seeing the phone layout at phone size is the point of asking for it.
//
// Tablet is 991 rather than a device's physical width, because a reviewer is
// signing off a *layout*, not a gadget. Sites overwhelmingly switch to their
// desktop layout at 992 (Bootstrap's `lg`, and the convention everyone else
// copied), so 991 is the last pixel of the tablet band — the widest the tablet
// layout ever gets, and where it is most likely to break. A value nearer the
// middle of the band, as this was at 820, renders the same CSS but never shows
// the reviewer the case that fails.
export const DEVICES = [
  { key: 'wide', label: 'Wide', width: 1920, fluid: true },
  { key: 'desktop', label: 'Desktop', width: 1440, fluid: true },
  { key: 'tablet', label: 'Tablet', width: 991 },
  { key: 'phone', label: 'Phone', width: 390 },
];

export const deviceWidth = (key) => (DEVICES.find((d) => d.key === key) || DEVICES[0]).width;
export const isDevice = (key) => DEVICES.some((d) => d.key === key);

// Which of those four a width nobody chose from the list counts as.
//
// Compare captures at whatever the Figma frame was drawn at — 1512 for a
// MacBook mock, 768 for a tablet one — and a comment left there still has to
// name a device, because that is how the review page decides which pins belong
// on what it is showing. The width it was really placed at is kept on the
// comment beside it; this is only the band.
//
// Nearest, rather than the widest that fits: 768 is a tablet layout everywhere
// it matters, and "widest that fits" would file it under Phone.
export function deviceForWidth(width) {
  const w = Number(width);
  if (!Number.isFinite(w) || w <= 0) return 'desktop';
  let best = DEVICES[0];
  for (const d of DEVICES) {
    if (Math.abs(d.width - w) < Math.abs(best.width - w)) best = d;
  }
  return best.key;
}

/* ---------------- Status ---------------- */

export const STATUSES = ['open', 'paused', 'closed'];

// What the review is actually doing right now, which is not always its stored
// status: a deadline that has passed stops new comments without anybody having
// to remember to close it.
//
// Returns one of:
//   open    — accepting comments
//   paused  — link works, comments read-only, deliberately
//   expired — same, because the deadline passed
//   closed  — finished
//
// There is no state for a dead link: killing one means deleting the review, and
// a deleted review resolves to nothing at all. `revoked` is a column no code
// writes any more — it is read here so that a row left over from when the
// feature existed says "closed" rather than quietly reading as open.
export function effectiveStatus(review, now = new Date()) {
  if (!review || review.revoked) return 'closed';
  if (review.status === 'closed') return 'closed';
  if (review.status === 'paused') return 'paused';
  if (review.deadline) {
    const due = Date.parse(review.deadline);
    if (Number.isFinite(due) && due < now.getTime()) return 'expired';
  }
  return 'open';
}

export const canComment = (review, now = new Date()) => effectiveStatus(review, now) === 'open';

// Why the composer is disabled, in the words the reviewer needs. Anything that
// isn't "you may comment" has to explain itself, or the page just looks broken.
export function statusReason(state) {
  switch (state) {
    case 'paused':
      return 'Commenting is paused on this review.';
    case 'expired':
      return 'The deadline for feedback on this review has passed.';
    case 'closed':
      return 'This review has been closed.';
    default:
      return '';
  }
}

/* ---------------- Comment status ----------------
 *
 * The statuses above belong to the *review* — whether the link still takes
 * feedback. These belong to one comment, and are a different question: where a
 * single piece of feedback has got to.
 *
 * Two of them were enough while a comment was only ever raised or dealt with.
 * They stopped being enough as soon as a review had a dozen points on it and
 * somebody had to say which ones were being worked on — "open" covered the note
 * nobody had read, the fix in progress, and the fix waiting to be checked, so
 * the list said twelve open and meant nothing.
 *
 * The order is the order a comment moves through them, and the list is
 * published to the page (see publicReview) rather than copied into it, so
 * adding a fifth is a change in one place.
 */
export const COMMENT_STATUSES = [
  { key: 'active', label: 'Active', colour: '#2563eb' },
  { key: 'in_progress', label: 'In Progress', colour: '#d97706' },
  { key: 'in_review', label: 'In Review', colour: '#7c3aed' },
  { key: 'resolved', label: 'Resolved', colour: '#059669' },
];

// The one that means finished. Named rather than spelled out at each call site,
// because "not this" is what every count of outstanding feedback is made of —
// the badge in the sidebar, the "3 open" on a review row — and those must all
// agree about which single status stops the clock.
export const DONE_STATUS = 'resolved';

export const isCommentStatus = (key) => COMMENT_STATUSES.some((s) => s.key === key);

// What a stored status means now. Rows written when there were two of these
// carry 'open', which is exactly what 'active' now says, so it is read as that
// rather than migrated — nothing is gained by rewriting history, and a row that
// arrives from a backup later would need the same fallback anyway.
//
// Anything unrecognised also reads as 'active'. A comment whose status cannot
// be understood is still a piece of feedback somebody has to deal with, and
// hiding it behind a filter that matches nothing is the worse failure.
export function normaliseCommentStatus(value) {
  const key = String(value ?? '').trim();
  if (isCommentStatus(key)) return key;
  return 'active';
}

// The status a request asked for, or null if it named one that does not exist.
// Separate from the function above because a *write* must refuse what it does
// not understand — silently storing 'active' because the caller sent a typo
// would make the endpoint lie about what it did.
export function validCommentStatus(value) {
  const key = String(value ?? '').trim();
  // Still accepted from a page built before the four existed. It is the same
  // state under the old name, so it is translated rather than refused.
  if (key === 'open') return 'active';
  return isCommentStatus(key) ? key : null;
}

/* ---------------- Where the comment was left ----------------
 *
 * "The button is broken" is half a bug report. The other half is which browser
 * it was broken in, and that is the half a reviewer never thinks to type.
 *
 * The browser sends it on every request anyway, so it is read from the
 * user-agent rather than asked for. What is kept is the summary, not the
 * string: the raw header is a long fingerprint that says more about the person
 * than about the bug, and everything anybody acts on is in two words.
 */

// Longest thing that could be needed for a name-and-version, if the
// summariser is ever handed something odd. Guards the column, not the parse.
export const MAX_ENV = 60;

// Order matters. Every Chromium browser says "Chrome" somewhere in its
// user-agent and Chrome itself says "Safari", so the specific ones have to be
// asked about first or everything reads as Chrome and Chrome reads as Safari.
const BROWSERS = [
  [/\bEdg(?:e|A|iOS)?\/(\d+)/, 'Edge'],
  [/\bOPR\/(\d+)/, 'Opera'],
  [/\bSamsungBrowser\/(\d+)/, 'Samsung Internet'],
  [/\bFirefox\/(\d+)/, 'Firefox'],
  [/\bChrome\/(\d+)/, 'Chrome'],
  // Safari puts the browser version in `Version/`; the `Safari/` number is the
  // engine build and is not what anybody means by "Safari 17".
  [/\bVersion\/(\d+)[\d.]*\s+(?:Mobile\/\S+\s+)?Safari\//, 'Safari'],
];

export function browserOf(userAgent) {
  const ua = String(userAgent || '');
  for (const [re, name] of BROWSERS) {
    const hit = ua.match(re);
    if (hit) return `${name} ${hit[1]}`;
  }
  return null;
}

export function osOf(userAgent) {
  const ua = String(userAgent || '');
  // Deliberately no number. Windows 11 reports itself as NT 10.0 exactly like
  // Windows 10 does — the two are only told apart by a client hint nobody
  // sends us — so printing "Windows 10" would be a guess that is wrong on
  // every new machine. The word alone is true.
  if (/Windows NT 10/.test(ua)) return 'Windows';
  const nt = ua.match(/Windows NT ([\d.]+)/);
  if (nt) return { '6.3': 'Windows 8.1', '6.2': 'Windows 8', '6.1': 'Windows 7' }[nt[1]] || 'Windows';
  if (/\bCrOS\b/.test(ua)) return 'ChromeOS';
  // Before the Mac check: an iPad in desktop mode calls itself a Macintosh, and
  // the touch-points give it away in the browser rather than here, so this only
  // catches the honest ones.
  const ios = ua.match(/\b(?:iPhone|iPad|iPod).*?OS (\d+)[._](\d+)/);
  if (ios) return `iOS ${ios[1]}.${ios[2]}`;
  const android = ua.match(/\bAndroid (\d+)/);
  if (android) return `Android ${android[1]}`;
  if (/\bMac OS X\b/.test(ua)) return 'macOS';
  if (/\bLinux\b/.test(ua)) return 'Linux';
  return null;
}

// A browser window size, as the reviewer's own screen — not the width the page
// was laid out at, which is the device they picked and is shown beside this.
const size = (w, h) => {
  const x = Math.round(Number(w));
  const y = Math.round(Number(h));
  if (!Number.isFinite(x) || !Number.isFinite(y) || x <= 0 || y <= 0) return null;
  // A sanity ceiling, not a limit anybody meets: this is a number a browser
  // sent us, and it is going straight into a row and then onto a page.
  if (x > 100000 || y > 100000) return null;
  return `${x}x${y}`;
};

/**
 * The line shown under a comment — "Chrome 152 · Windows · 1613x885".
 *
 * Every part is optional and the whole thing is null when nothing could be
 * worked out, so a comment from a browser that sent no user-agent renders
 * nothing rather than a row of blanks.
 */
export function describeEnv({ userAgent = null, screenW = null, screenH = null } = {}) {
  const browser = browserOf(userAgent);
  const os = osOf(userAgent);
  const screen = size(screenW, screenH);
  if (!browser && !os && !screen) return null;
  return { browser, os, screen };
}

/* ---------------- Who can be mentioned ----------------
 *
 * Typing `@` in a comment offers the people already involved: everyone who has
 * commented on this review, and the accounts in the backoffice.
 *
 * The thing this has to get right is that a *name* is not an identity. Two
 * reviewers called Saurav Pareek are two people, and a mention stored as the
 * text "@Saurav Pareek" cannot be resolved back to either of them — which
 * matters the moment a mention has to email somebody. So each person gets an
 * id, the browser sends the id back, and the server resolves it.
 *
 * That id must not be the address. Anyone holding the share link can read this
 * payload, and publishing reviewer emails through it is the thing publicReview
 * is built to prevent — so the id is a digest of the address rather than the
 * address. Same input, same id, every time, and nothing to read out of it.
 */

export const MAX_MENTIONS = 20;

const personId = (prefix, key) =>
  prefix + ':' + createHash('sha256').update(String(key).toLowerCase()).digest('hex').slice(0, 16);

/**
 * The mentionable people for one review.
 *
 * `reviewers` are rows of `{ author_name, author_email }` — the distinct
 * authors on this review. `users` are backoffice accounts.
 *
 * Staff are offered to guests as well as to signed-in viewers. That is a
 * decision about this install rather than a law of the app: a client's whole
 * reason to mention somebody is to get a specific person to look, and a list
 * with only other clients in it does not do that. What it costs is that your
 * usernames are visible to anyone holding a share link — which is why the
 * *addresses* still are not, and why assigning stays signed-in-only.
 */
export function mentionablePeople({ reviewers = [], users = [], me = null } = {}) {
  const out = [];
  const seen = new Set();
  // Who is asking, so the picker can leave them out of their own list.
  // Marked rather than removed: the list is also what a posted comment is
  // resolved against, and dropping somebody here would make an id the page
  // legitimately holds stop working. What is hidden is the *menu entry* — see
  // publicPerson and MentionBox.
  //
  // Only ever set when the server actually knows: a backoffice session, or a
  // reviewer who has proved their address. A guest on an install with
  // verification switched off is nobody in particular, so everyone stays in
  // their list — which is the old behaviour, and not wrong, merely less tidy.
  const myName = me && me.username ? collapse(me.username).toLowerCase() : '';
  const myMail = me && me.email ? String(me.email).toLowerCase() : '';
  // Addresses already accounted for by a team account. Somebody on the team
  // who has also commented is one person, not two, and offering them twice
  // makes the list read as though the app cannot tell — which is exactly the
  // complaint two identical "Govind" rows produce. Matched on the address, not
  // the name: same address is the same person, and same name is a guess.
  const staffMail = new Set();

  for (const u of users) {
    const name = collapse(u.username);
    if (!name) continue;
    const id = personId('u', name);
    if (seen.has(id)) continue;
    seen.add(id);
    const email = u.email || null;
    const low = email ? String(email).toLowerCase() : '';
    if (low) staffMail.add(low);
    // By address first, then by account name — an account is identified by
    // either, and a reviewer signed in as themselves matches on the address.
    const mine = (!!low && low === myMail) || (!!myName && name.toLowerCase() === myName);
    out.push({ id, name, kind: 'user', email, me: mine });
  }

  for (const r of reviewers) {
    const name = collapse(r.author_name);
    if (!name) continue;
    const email = r.author_email ? String(r.author_email).toLowerCase() : null;
    if (email && staffMail.has(email)) continue;
    // Keyed on the address, because that is what makes two people with one
    // name two people. A row from before addresses were collected has none, so
    // it falls back to the name and merges with its namesakes — which is the
    // best that can be done with what was stored.
    const id = personId('r', email || name);
    if (seen.has(id)) continue;
    seen.add(id);
    // Only by address here. A reviewer is not an account, so their name is not
    // a handle — two of them can share one, and matching on it would hide
    // somebody else's namesake from the list along with you.
    out.push({ id, name, kind: 'reviewer', email, me: !!email && email === myMail });
  }

  return out;
}

/** What a guest is told about them: who they are, never how to reach them. */
export const publicPerson = (p) => ({
  id: p.id,
  name: p.name,
  kind: p.kind,
  // True for whoever is asking. The picker leaves them out — mentioning
  // yourself inserts your own name and mails nobody, so offering it is a menu
  // item that does nothing.
  me: !!p.me,
});

/**
 * The people a posted comment claims to mention, resolved against the list the
 * review actually offers.
 *
 * An id nobody offers is dropped rather than refused, for the same reason an
 * unrecognised label is: the list can change between the page loading and the
 * comment being sent, and losing a mention is better than losing the comment.
 */
export function resolveMentions(ids, people = []) {
  const want = Array.isArray(ids) ? ids : [];
  const by = new Map(people.map((p) => [p.id, p]));
  const out = [];
  const seen = new Set();
  for (const raw of want.slice(0, MAX_MENTIONS)) {
    const id = String(raw ?? '');
    const hit = by.get(id);
    if (!hit || seen.has(id)) continue;
    seen.add(id);
    out.push(hit);
  }
  return out;
}

/* ---------------- Validation ---------------- */

export const MAX_NAME = 60;
export const MAX_EMAIL = 160;
export const MAX_BODY = 4000;
export const MAX_TITLE = 140;
export const MAX_LABEL = 40;

// Guest input, so this is validation rather than tidying: the caller gets an
// error it can return verbatim, and nothing half-parsed reaches the database.
class InvalidInput extends Error {}
export { InvalidInput };

const collapse = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

// Comment bodies keep their line breaks — a reviewer listing three things wants
// three lines — but lose trailing whitespace and runs of blank lines.
const tidyBody = (s) =>
  String(s ?? '')
    .replace(/\r/g, '')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

function requireText(value, what, max, tidy = collapse) {
  const text = tidy(value);
  if (!text) throw new InvalidInput(`${what} is required`);
  if (text.length > max) throw new InvalidInput(`${what} must be ${max} characters or fewer`);
  return text;
}

// The same shape check the rest of the app uses for an address (see server.js),
// deliberately not a stricter one: this is how to reach the person who left the
// feedback, and nothing here sends to it, so the only thing worth catching is a
// typed-in mistake. A regex that tried to be RFC-correct would reject real
// addresses and buy nothing — an address is only ever proved by mailing it.
//
// Lowercased because it is the one thing a reviewer will type inconsistently
// across two sessions on the same review, and "Priya@x.com" and "priya@x.com"
// standing as two people in the thread is the bug that causes.
export function validateEmail(raw, what = 'Email') {
  const text = requireText(raw, what, MAX_EMAIL, (s) => collapse(s).toLowerCase());
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(text)) {
    throw new InvalidInput('Enter a valid email address');
  }
  return text;
}

// Only http(s), and only an absolute URL: this string ends up in an iframe src
// and an <a href> on the review page, so `javascript:` and friends must never
// reach it. Returns the normalised URL.
export function validateUrl(raw) {
  const text = collapse(raw);
  if (!text) throw new InvalidInput('URL is required');
  let u;
  try {
    u = new URL(text);
  } catch {
    throw new InvalidInput('Enter a full URL, including https://');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new InvalidInput('Only http and https URLs can be reviewed');
  }
  return u.toString();
}

// A deadline is optional, and stored as an ISO instant. A date in the past is
// refused at creation — it would make a review that is expired on arrival.
export function validateDeadline(raw, now = new Date()) {
  const text = collapse(raw);
  if (!text) return null;
  const ms = Date.parse(text);
  if (!Number.isFinite(ms)) throw new InvalidInput('Deadline is not a valid date');
  if (ms < now.getTime()) throw new InvalidInput('Deadline is in the past');
  return new Date(ms).toISOString();
}

/**
 * A label somebody is adding to the vocabulary.
 *
 * One rule shared by the two places that create one — the Labels panel in the
 * backoffice, and the `+` on a comment — because a name the panel accepts and
 * the review page refuses (or the other way round) is a bug nobody would think
 * to look for.
 *
 * The colour is checked hard, not tidied: it is written into a `style`
 * attribute on the review page, so anything that is not six hex digits is a
 * stylesheet injection waiting for a place to happen. An absent colour is
 * legitimate and takes the stored default.
 */
export function validateLabel(input, { fallback = '#bfa660' } = {}) {
  const name = requireText(input && input.name, 'Label name', MAX_LABEL);
  const raw = collapse(input && input.colour);
  if (raw && !/^#[0-9a-f]{6}$/i.test(raw)) {
    throw new InvalidInput('Colour must be a hex value like #bfa660');
  }
  return { name, colour: (raw || fallback).toLowerCase() };
}

/**
 * Whether a name is already in a vocabulary, ignoring case and spacing — the
 * two ways the same label gets typed twice. Returns the existing one, so a
 * caller can hand that back instead of making a duplicate.
 */
export function labelNamed(labels, name) {
  const want = collapse(name).toLowerCase();
  return (labels || []).find((l) => collapse(l.name).toLowerCase() === want) || null;
}

export function validateReview(input, now = new Date()) {
  const url = validateUrl(input.url);
  // An untitled review is normal — you paste a URL and send it. Name it after
  // the page rather than making the sender think of something.
  const title = collapse(input.title) || defaultTitle(url);
  if (title.length > MAX_TITLE) throw new InvalidInput(`Title must be ${MAX_TITLE} characters or fewer`);
  const device = isDevice(input.device) ? input.device : 'desktop';
  return {
    url,
    title,
    deadline: validateDeadline(input.deadline, now),
    viewportW: deviceWidth(device),
  };
}

function defaultTitle(url) {
  try {
    const u = new URL(url);
    const path = u.pathname.replace(/\/+$/, '');
    return (u.hostname.replace(/^www\./, '') + path).slice(0, MAX_TITLE);
  } catch {
    return 'Review';
  }
}

/* ---------------- Pages ---------------- */

// A review is one site, not one page: the reviewer browses it, and a comment
// belongs to the page they were on. That page is identified by its path and
// query, never by a host — the origin always comes from the review, so a value
// arriving from a browser cannot point a capture at somebody else's server.
//
// The query counts. `/search?q=sofa` and `/search?q=chair` are different pages
// to look at, and treating them as one would show a pin from one on the other.
export const MAX_PATH = 512;
export const ENTRY_PATH = '/';

// The page a review opens on, as a path. Not always `/`: a review can be of a
// product page, and its own page has to be identified the same way as any other
// the reviewer browses to — otherwise capturing "the review's page" would
// capture the site's home page instead.
export const entryPathOf = (url) => {
  try {
    const u = new URL(url);
    return normalisePath(u.pathname + u.search);
  } catch {
    return ENTRY_PATH;
  }
};

/* ---------------- Query parameters that are not the page ----------------
 *
 * The query counts — see above — because `/search?q=sofa` and `/search?q=chair`
 * are different pages to look at. Tracking parameters are the exception: they
 * say how somebody arrived, not where they are.
 *
 * This is not a tidiness, it is the difference between the feature working and
 * not. Google's cross-domain linker (`_gl`) is appended by the site's own
 * scripts to its own links, and its value changes on every navigation. Without
 * this, a reviewer who browses to a page and comments on it, then comes back
 * and browses there again, is on a path that has never been seen before: their
 * pins are filed under the old spelling and do not appear, and the review
 * spends one of its few captures re-shooting a page it already has. Measured
 * on a live review — three captures of one page, three different `_gl` values,
 * and the pins on none of them.
 *
 * Exact names plus the `utm_` family. Deliberately a list rather than "drop
 * anything that looks generated": a real parameter that happens to be long is
 * still the page, and dropping it would merge two genuinely different ones.
 */
export const TRACKING_PARAMS = [
  '_gl', '_ga', '_gac', 'gclid', 'gbraid', 'wbraid', 'dclid', 'gclsrc',
  'fbclid', 'igshid', 'twclid', 'ttclid', 'li_fat_id', 'epik',
  'msclkid', 'yclid', 'rb_clickid', 'irclickid', 's_kwcid',
  'mc_cid', 'mc_eid', '_hsenc', '_hsmi', 'vero_id', 'oly_enc_id', 'mkt_tok',
];

const isTracking = (key) => {
  const k = String(key).toLowerCase();
  return k.startsWith('utm_') || TRACKING_PARAMS.includes(k);
};

/**
 * Drop those from a query string, keeping everything else in its original
 * order. Returns '' when nothing is left, so a path does not end in a bare `?`.
 */
export function stripTracking(search) {
  const text = String(search ?? '');
  if (!text || text === '?') return '';
  const params = new URLSearchParams(text.startsWith('?') ? text.slice(1) : text);
  for (const key of [...params.keys()]) if (isTracking(key)) params.delete(key);
  const out = params.toString();
  return out ? '?' + out : '';
}

export function normalisePath(value) {
  let text = String(value ?? '').trim();
  if (!text) return ENTRY_PATH;
  // A fragment is the same page as far as the server is concerned — it never
  // reaches it — and would otherwise capture the same page twice.
  text = text.split('#')[0];
  // Read as a path even when it looks like something else. `//evil.test/x` is
  // protocol-relative to a URL parser but is only ever a path here, and an
  // absolute URL from a browser that has been tampered with becomes its path.
  if (/^[a-z][a-z0-9+.-]*:/i.test(text)) {
    try {
      const u = new URL(text);
      // Only a web address has a page to capture. `javascript:` and friends name
      // no page at all, so they fall back rather than leaving their body behind
      // as a path.
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return ENTRY_PATH;
      text = u.pathname + u.search;
    } catch {
      return ENTRY_PATH;
    }
  }
  text = text.replace(/^\/+/, '/');
  if (!text.startsWith('/')) text = `/${text}`;
  // Last, so it applies however the path arrived — as a path, or extracted
  // from an absolute URL above.
  const cut = text.indexOf('?');
  if (cut >= 0) text = text.slice(0, cut) + stripTracking(text.slice(cut));
  if (text.length > MAX_PATH) return ENTRY_PATH;
  return text;
}

/* ---------------- Pins ---------------- */

// A pin lives in page-document space: a fraction across the width, and a pixel
// offset from the top of the document. That is what survives the reviewer's
// window being a different size from the sender's — a pin stored in *viewport*
// coordinates would land somewhere else on every screen.
//
// Both are clamped rather than rejected. An off-page pin is a rounding error at
// the edge of the overlay, not an attack, and dropping the comment because of
// half a pixel would lose real feedback.
export function normalisePin({ xPct, yPx, pageHeight, device }) {
  const x = Number(xPct);
  const y = Number(yPx);
  // No pin at all is valid: a general comment about the page isn't attached to
  // any one place on it.
  if (!Number.isFinite(x) || !Number.isFinite(y)) return { xPct: null, yPx: null, device: null };
  const maxY = Number.isFinite(Number(pageHeight)) && pageHeight > 0 ? Number(pageHeight) : null;
  return {
    xPct: Math.min(1, Math.max(0, x)),
    yPx: Math.max(0, maxY ? Math.min(maxY, Math.round(y)) : Math.round(y)),
    device: isDevice(device) ? device : 'desktop',
  };
}

/* ---------------- Comments ---------------- */

// Normalise what a guest posted into exactly the columns the row has. Throws
// InvalidInput on anything missing or overlong; never trusts a field it wasn't
// asked for.
//
// `labels` is the vocabulary the review offers. An unrecognised label is
// dropped rather than refused: the list can change between the page loading and
// the comment being posted, and losing a tag is better than losing the comment.
export function normaliseComment(input, { pageHeight = null, labels = [] } = {}) {
  const authorName = requireText(input.authorName, 'Your name', MAX_NAME);
  // Required, like the name: feedback you cannot go back to the author about is
  // half a message, and by the time a comment is being read the reviewer has
  // usually closed the tab. Rows written before this existed keep a null
  // address — the column is nullable for them, and nothing may be read from it
  // without a fallback.
  const authorEmail = validateEmail(input.authorEmail, 'Your email');
  const body = requireText(input.body, 'Comment', MAX_BODY, tidyBody);

  const label = collapse(input.label);
  const known = labels.some((l) => (typeof l === 'string' ? l : l.name) === label);

  const parentId = Number.isInteger(input.parentId) ? input.parentId : null;
  // A reply belongs to its parent's pin, not to a new one — it is a thread, not
  // a second marker on the page.
  const pin = parentId
    ? { xPct: null, yPx: null, device: null }
    : normalisePin({ ...input, pageHeight });

  // The reviewer's own window, which only the browser knows. Never required
  // and never trusted for anything — it is printed back as text and nothing
  // branches on it — so a missing or silly value is dropped, not refused.
  const screen = size(input.screenW, input.screenH);

  return {
    parentId,
    authorName,
    authorEmail,
    body,
    label: known ? label : null,
    screenW: screen ? Math.round(Number(input.screenW)) : null,
    screenH: screen ? Math.round(Number(input.screenH)) : null,
    ...pin,
    viewportW: pin.device ? deviceWidth(pin.device) : null,
    // The page it was left on. A reply inherits its parent's page rather than
    // claiming one, for the same reason it inherits the pin.
    path: parentId ? null : normalisePath(input.path),
  };
}

/* ---------------- The guest's view ---------------- */

// What /api/review/:token is allowed to answer with. Built as an allow-list, so
// a column added to `reviews` later cannot leak through this endpoint by
// accident — which is the whole risk of having one unauthenticated route.
//
// Deliberately absent: site_id, run_id, token, created_by, and the reviewer IP
// addresses and email addresses on comments. A guest has no business knowing
// which site in the backoffice this is, who set it up, or who else has looked
// at it.
//
// The email especially. Anyone holding the link can read this payload, so
// publishing it would turn one forwarded review into every reviewer's address —
// which is why it is added by the backoffice route instead, beside the IP.
export function publicReview(
  review,
  comments,
  {
    labels = [],
    now = new Date(),
    canManage = false,
    captures = [],
    filesByComment = null,
    assignees = [],
    people = [],
    mentionsByComment = null,
  } = {}
) {
  const state = effectiveStatus(review, now);
  const all = captures || [];
  // Whether the site can be *browsed* live is a fact about the site, not about
  // one of its pages, so it is answered once here rather than per capture. The
  // page the review opens on is the one that was tested for it.
  const home = entryPathOf(review && review.url);
  const entry = all.find((c) => (c.path || home) === home) || all[0] || null;
  return {
    title: review.title,
    url: review.url,
    status: state,
    reason: statusReason(state),
    canComment: state === 'open',
    // Whether the person looking is signed in to the backoffice. A plain
    // boolean on purpose: it says which of the two this viewer is without
    // telling a guest anything about the review's id, its site, or who set it
    // up. Nothing in the bar is gated on it at the moment — it stays because
    // the contract publishes it and a control for staff may want it again.
    canManage: !!canManage,
    deadline: review.deadline || null,
    // The width the review was created at, which is where it opens.
    viewportW: review.viewport_w || 1440,
    // Every width on offer. Just the list: what has been captured is in
    // `captures` below, because a capture is now per page as well as per width.
    devices: DEVICES.map((d) => ({ ...d })),
    canBrowse: !!entry && entry.mode === 'iframe',
    // The page the review opens on — not always `/`, since a review can be of a
    // product page. The guest page needs it to know which capture is "this
    // review's page" and where browsing starts.
    entryPath: home,
    // Every page-and-width that has an image to pin on. Absent from this list
    // means nobody has commented on that page at that width yet; asking
    // captures it once and it stays captured. See the cap in lib/db.js —
    // browsing is free, and only commenting on a new page costs a capture.
    captures: all.map(publicCapture),
    labels: labels.map((l) => ({ name: l.name, colour: l.colour })),
    // The status vocabulary, published rather than compiled into the page, so
    // the filter chips and the dropdown are built from the same list the
    // server validates against and cannot drift from it.
    statuses: COMMENT_STATUSES.map((s) => ({ ...s })),
    // Who a comment may be handed to. Empty for a guest — the staff list is
    // not theirs to see — which is also what hides the control, since there is
    // nothing to choose from. The routes check the session again regardless.
    assignees: canManage ? assignees.map(String) : [],
    // Who `@` offers. Names and opaque ids only — see mentionablePeople for
    // why the address never travels, and why staff are on this list for
    // everyone while `assignees` above stays signed-in-only.
    people: (people || []).map(publicPerson),
    comments: (comments || []).map((c) =>
      publicComment(c, listAt(filesByComment, c.id), listAt(mentionsByComment, c.id))
    ),
  };
}

// Attached images, and mentions, are looked up per comment rather than joined
// onto the row: there are none on most comments and several on a few. A missing
// map means "this caller did not ask", which reads as none rather than as an
// error — the backoffice route and the POST reply both answer one comment and
// fill theirs in directly.
const listAt = (map, id) => {
  if (!map) return [];
  return (map instanceof Map ? map.get(id) : map[id]) || [];
};

export function publicCapture(c) {
  return {
    path: c.path || ENTRY_PATH,
    device: c.device,
    // Ready to comment on means there is an image to pin against, not just a
    // row. A capture taken before images were stored for framable sites has a
    // height but no picture, and has to be taken again.
    //
    // It also has to have been taken at the width that width now means. Moving
    // Tablet from 820 to 991 left stored pictures narrower than the frame they
    // are shown in, and the frame does not shrink to them — it stretches the
    // picture, so the reviewer signs off a blurred page whose pin coordinates no
    // longer describe it. Saying "not ready" puts it through the path a capture
    // nobody has asked for already takes: the page re-shoots itself on open.
    ready: !!c.has_shot && !!c.page_height && c.width === deviceWidth(c.device),
    pageHeight: c.page_height || null,
    capturedAt: c.captured_at || null,
  };
}

// No author_email here on purpose — see publicReview above. The backoffice
// route adds it to what this returns; nothing a guest can reach may.
//
// `files` is the metadata of any images attached to this comment — never the
// bytes. A picture is fetched from a route of its own, so that a review with
// twenty screenshots on it is still one small JSON response and the browser can
// cache each image separately. See lib/attachments.js.
export function publicComment(c, files = [], mentions = []) {
  return {
    id: c.id,
    files,
    // Who this comment mentioned. Name and id, never the address it was sent
    // to — the page needs this only to highlight the right words in the body,
    // and matching on the text alone would highlight two namesakes as one.
    mentions: (mentions || []).map((m) => ({ id: m.person_id || m.id, name: m.name })),
    parentId: c.parent_id || null,
    author: c.author_name,
    body: c.body,
    xPct: c.x_pct,
    yPx: c.y_px,
    device: c.device || null,
    // Which page of the site it was left on.
    path: c.path || null,
    label: c.label || null,
    status: normaliseCommentStatus(c.status),
    // Who is dealing with it — a backoffice username, or null for nobody.
    // Published to guests as well as staff on purpose: "somebody has this" is
    // the answer a client is waiting for, and a username is not a secret to
    // anyone already holding the link to the work.
    assignee: c.assignee || null,
    resolvedBy: c.resolved_by || null,
    resolvedAt: c.resolved_at || null,
    // Browser, OS and window size, summarised — never the raw user-agent. See
    // describeEnv above for why the header itself does not leave the server.
    env: describeEnv({ userAgent: c.user_agent, screenW: c.screen_w, screenH: c.screen_h }),
    createdAt: c.created_at,
  };
}

/* ---------------- Guest rate limiting ---------------- */

// The comment endpoint is the only place in this app where somebody with no
// account can write to the database, so it needs a ceiling. This is not the
// login throttle: there is no failure to count. It caps *successful* posts,
// because the abuse here is volume, not guessing.
//
// The numbers are set so a real reviewer never meets them — going through a
// long page and leaving twenty notes is normal — while a script filling the
// table is stopped in under a minute. In memory on purpose: a throttle, not an
// audit trail, and losing it on restart is fine.
const POST_WINDOW_MS = 10 * 60 * 1000;
const MAX_POSTS = 40;
const posts = new Map(); // key -> { count, first }

/** @returns {{allowed: boolean, retryAfterSec: number}} */
export function checkCommentRate(key, now = Date.now()) {
  return takeFixedWindow(posts, key, POST_WINDOW_MS, MAX_POSTS, now);
}

export function sweepCommentRate(now = Date.now()) {
  for (const [key, b] of posts) if (now - b.first > POST_WINDOW_MS) posts.delete(key);
}

// Test seam: the counter is module state, and one test must not inherit
// another's.
export function resetCommentRate() {
  posts.clear();
}

// The share link to hand out. Built from the request's own host so it is
// correct behind a proxy, on a LAN address, or on localhost, without a base-URL
// setting somebody has to remember to change.
//
// Links handed out before this app moved to extensionless URLs pointed at
// /review.html?t=…; server.js still answers those and redirects them here, so
// nothing already sent to a reviewer stops working.
export function shareUrl(origin, token) {
  return `${String(origin).replace(/\/+$/, '')}/review?t=${encodeURIComponent(token)}`;
}
