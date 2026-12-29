// Express server: the JSON API behind the web UI. Next serves the pages.
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { randomUUID, randomBytes, createHash } from 'crypto';
import { lookup as dnsLookup } from 'node:dns/promises';
import { readFileSync } from 'node:fs';
import sharp from 'sharp';
// libvips keeps up to 50MB of finished operations in memory in case the same
// operation is asked for again on the same image. Nothing here ever asks: every
// crop, resize and encode starts from a fresh sharp(buffer), which libvips sees
// as a new image, so the cache could only fill and never hit. Off, so a Design
// Match or a review report does not leave that much resident for the rest of
// the uptime. One call is enough: the cache is per process, shared by every
// module that imports sharp.
sharp.cache(false);
// `resolveMode` went with /api/run — a site's mode comes from its row, and
// lib/tester.js resolves it internally. `SITE_MODES` is the validator for it:
// narrower than the engine's `MODES`, which still carries the single-page mode
// Manual QA (/compare) runs on.
import { runTests, auditOnePage, SITE_MODES, BUILTIN_TESTS, PAGE_CHECKS, CRAWL_TABS_MAX } from './lib/tester.js';
import { compareRecheck } from './lib/recheck.js';
import { buildWorkbook, reportFilename, collectIssues } from './lib/report.js';
import { buildFeedbackWorkbook, feedbackFilename } from './lib/reviewreport.js';
import { captureScreenshot, checkFramable, withPreparedPage, UA } from './lib/screenshot.js';
import { parseFigmaTarget, isFigmaShareLink, verifyFigmaToken } from './lib/visualdiff.js';
import {
  FIGMA_TOKEN_MISSING,
  clearFigmaToken,
  figmaToken,
  figmaTokenSource,
  requireFigmaToken,
  saveFigmaToken,
} from './lib/figma.js';
import {
  CLICKUP_LIST_MISSING,
  attachFile,
  buildIssueSheet,
  clearClickupToken,
  clickupListEditable,
  clickupListId,
  clickupToken,
  clickupTokenEditable,
  createTask,
  fetchLists,
  listIdForSite,
  saveClickupListId,
  saveClickupToken,
  sheetFilename,
  taskExists,
  taskForRule,
} from './lib/clickup.js';
// The comparison's own imports went with it to lib/figmacompare.js. What is
// left is what routes here still touch directly: the prototype device for the
// Compare shell, and the width cap the autocompare route re-clamps against.
import { fetchFigmaPrototypeDevice, MAX_VIEWPORT_WIDTH } from './lib/sections.js';
// Only the frame reader now: the comparison itself is run by lib/runner.js for
// a Design Match run, and no longer from a route here.
import { resolveFrameWidth } from './lib/figmacompare.js';
import { buildDesignDoc, designDocFilename, designFindingsView, designIssueList, missingSectionShot } from './lib/designdoc.js';
import * as db from './lib/db.js';
import * as runner from './lib/runner.js';
import {
  MENU_SETTING,
  HIDEABLE,
  GRANTABLE,
  LABELS as FEATURE_LABELS,
  readHidden,
  readPermissions,
  sanitiseHidden,
  sanitisePermissions,
  permissionsFor,
  requiredPermission,
  blockedFeature,
} from './lib/features.js';
import { diffIssues, issueCategory } from './lib/issues.js';
// `pageKey` and `samePage` were defined in this file; they moved to lib so the
// depth walk that shares their notion of "the same page" could be tested.
import { pageKey, samePage, crawlDepths, pageFactsIndex } from './lib/crawlgraph.js';
import { groupSeoIssues, describeSeoIssue, SEO_CATALOGUE } from './lib/seorules.js';
import { LOAD_CATALOGUE, cleanLoadDetail } from './lib/rulegroups/load.js';
import { JS_CATALOGUE } from './lib/rulegroups/js.js';
import { A11Y_CATALOGUE } from './lib/rulegroups/a11y.js';
import { A11Y_PAGE_BUDGET } from './lib/audits.js';
import { withoutShots, issueEvidence, buildLinkSources } from './lib/evidence.js';
import { issueTarget, captureIssueShot } from './lib/issueshot.js';
import {
  WEBHOOK_KEY,
  NOTIFY_MODES,
  DASHBOARD_URL_KEY,
  webhookUrl,
  dashboardUrl,
  isConfigured as notifyConfigured,
  sendNotification,
  sendRawNotification,
  reviewCommentsNotify,
  setReviewCommentsNotify,
} from './lib/notify.js';
import * as reviews from './lib/reviews.js';
import {
  resolveTarget,
  siteOrigins,
  redirectsToItself,
  landedOnSameOrigin,
  stripHeaders,
  rewriteHtml,
  proxyOrigin,
  looksClientRouted,
  cannotProxyPage,
  proxyErrorPage,
  InvalidTarget,
  mayKeepOrigin,
  PROXIED_SANDBOX,
} from './lib/proxy.js';
import { createLinkStore } from './lib/comparelink.js';
import {
  targetFor,
  proxyResponseHeaders,
  upstreamRequestHeaders,
  rewriteProxiedHtml,
  isHtml,
  canCarrySecureCookies,
  temporaryStatus,
  parseProxyBase,
  proxyKeyFromHost,
  withoutCookies,
  rescopedSetCookies,
  rescopeCookie,
} from './lib/siteproxy.js';
import {
  exportRunToSheets,
  isConfigured as sheetsConfigured,
  serviceAccountEmail,
  keyFilePath,
  parentFolderId,
  impersonateUser,
} from './lib/gsheets.js';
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
  SESSION_TTL_MS,
  checkRateLimit,
  recordFailure,
  clearFailures,
  rateLimitKeys,
  sweepRateLimit,
} from './lib/auth.js';
import {
  RESET_TOKEN_TTL_MS,
  isConfigured as mailConfigured,
  configWarnings as mailWarnings,
  mailStatus,
  mailSetting,
  saveMailSettings,
  smtpConfig,
  resetLink,
  sendMentionEmail,
  sendResetEmail,
  sendReviewerCode,
  sendTestEmail,
  verifyMail,
  explainMailFailure,
  diagnoseMailConnection,
} from './lib/mailer.js';
import * as reviewers from './lib/reviewers.js';
import * as attachments from './lib/attachments.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
// The API's own port. The browser talks to the Next app (PORT, 3000 by default)
// and never to this one directly — Next proxies /api/* here. API_PORT is
// honoured first so `PORT` keeps meaning "the address people open".
const PORT = process.env.API_PORT || process.env.PORT || 3001;

// Behind a reverse proxy (nginx, Caddy, IIS), req.ip and req.secure are only
// correct once Express is told to trust the forwarding headers. Set
// TRUST_PROXY=1 when you put HTTPS in front of this.
//
// A number is a hop count, and has to reach Express *as* a number: an
// environment variable is always a string, and Express reads a string as a list
// of addresses to trust — so the string "1" meant the address 0.0.0.1, which
// nothing connects from. Every request then looked like plain HTTP from
// Next's 127.0.0.1: no Secure cookie, and one rate-limit bucket shared by every
// visitor. Anything else ("loopback", "10.0.0.0/8, 127.0.0.1") is passed as is.
const trustProxy = (process.env.TRUST_PROXY || '').trim();
if (trustProxy) app.set('trust proxy', /^\d+$/.test(trustProxy) ? Number(trustProxy) : trustProxy);

// Results objects can be large on big crawls, so allow a generous JSON body.
//
// Skipped for the site proxy: those bodies belong to the reviewed site and are
// forwarded upstream as a stream. Parsing one here would consume it, and the
// site would receive an empty POST.
const jsonBody = express.json({ limit: '50mb' });
const SITE_PROXY_PREFIX = '/api/site-proxy/';
// The same-domain proxy's pass-through for a page's own background requests,
// and the cookies its scripts set — see those routes. Their bodies are the
// reviewed site's, exactly as above.
const REVIEW_SITE_BODY_PATH = /^\/api\/review\/[^/]+\/(xhr|cookie)$/;
const carriesSiteBody = (p) => p.startsWith(SITE_PROXY_PREFIX) || REVIEW_SITE_BODY_PATH.test(p);
app.use((req, res, next) => (carriesSiteBody(req.path) ? next() : jsonBody(req, res, next)));

// Send the session cookie with the Secure flag whenever the app is actually
// reachable over HTTPS. FORCE_SECURE_COOKIES=1 pins it on for setups where the
// TLS termination isn't visible to Express.
const isSecureRequest = (req) => !!process.env.FORCE_SECURE_COOKIES || req.secure;

/* ---------------- Request helpers ---------------- */

// Request bodies arrive straight from the browser, so every field is read as a
// string and validated rather than trusted.
const bodyStr = (req, key) => String((req.body && req.body[key]) ?? '');
const idParam = (req) => parseInt(req.params.id, 10);

// Was a field sent at all? Distinguishes "leave this alone" from "set it to
// false", which is what makes the PATCH endpoints genuinely partial.
const hasField = (body, key) => !!body && Object.prototype.hasOwnProperty.call(body, key);

// Answer 404 when a lookup came back empty. Returns the row so callers can write
// `const site = orNotFound(res, db.getSite(id), 'Site'); if (!site) return;`.
function orNotFound(res, row, what) {
  if (row) return row;
  res.status(404).json({ error: `${what} not found` });
  return null;
}

// A bounded integer from the query string, for `?limit=`.
const limitParam = (req, fallback, max) =>
  Math.min(parseInt(req.query.limit, 10) || fallback, max);

// `?siteId=` where the parameter is optional and "all sites" is a real answer.
const siteIdQuery = (req) => {
  const id = req.query.siteId ? parseInt(String(req.query.siteId), 10) : NaN;
  return Number.isInteger(id) ? id : null;
};

// A body field naming a row that must exist, or null. Used where an association
// is optional — a review can hang off a site and a run, or off neither.
const existingId = (raw, lookup) => {
  const id = parseInt(raw, 10);
  return Number.isInteger(id) && lookup(id) ? id : null;
};

// DELETE by id: 404 when there was no such row, `{ ok: true }` when there was.
// `remove` returns whether it deleted anything, which orNotFound reads as the
// row — so the wording matches every other 404 in the file.
const deleteRoute = (remove, what) => (req, res) => {
  if (!orNotFound(res, remove(idParam(req)), what)) return;
  res.json({ ok: true });
};

// Answer a lockout with the header that says when to come back. The message
// differs per endpoint so it names what was being attempted.
function tooManyAttempts(res, limited, message) {
  res.setHeader('Retry-After', String(limited.retryAfterSec));
  res.status(429).json({
    error: `${message} Try again in ${Math.ceil(limited.retryAfterSec / 60)} minute(s).`,
  });
}

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

// Stream a built workbook as a download.
async function sendWorkbook(res, wb, filename) {
  res.setHeader('Content-Type', XLSX_MIME);
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  await wb.xlsx.write(res);
  res.end();
}

// Send an image body with its caching rule. Stored evidence is immutable and
// cached for a day; a live capture or a re-shootable page is not.
function sendImage(res, buffer, type, cacheControl) {
  res.setHeader('Content-Type', type);
  res.setHeader('Cache-Control', cacheControl);
  res.send(buffer);
}

// The bytes out of a `data:` URL. Evidence screenshots are stored as data URLs
// in the run payload but served as plain images.
const decodeDataUrl = (value) => Buffer.from(String(value).split(',')[1] || '', 'base64');

// A stored run's evidence never changes, so it is cached for a day. A live
// capture is only held long enough to survive reopening the same accordion.
const STORED_SHOT_CACHE = 'private, max-age=86400';
const LIVE_SHOT_CACHE = 'private, max-age=300';

// How far back a per-rule sparkline on the SEO dashboard looks. Enough runs to
// show a direction, few enough that the line stays readable at 74px wide.
const SEO_TREND_RUNS = 10;

// The manual checklist entries somebody actually marked. Unmarked ones belong on
// the checklist, not in a result set or a report.
const markedChecklist = (run) =>
  db.manualChecklist(run.id, run.site_id).filter((m) => m.status);

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  // The proxied review page and the Compare pane's proxied page are the two
  // things here that are *meant* to be framed by another origin — both are
  // served from a second hostname on purpose, so that the framed site cannot
  // reach this app. SAMEORIGIN would block exactly that arrangement. See
  // lib/proxy.js proxyOrigin().
  if (!/^\/api\/(review\/[^/]+\/page|comparepage\/[^/]+)$/.test(req.path)) {
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  }
  res.setHeader('Referrer-Policy', 'same-origin');
  next();
});

/* ---------------- This server serves the API and nothing else ----------------
 *
 * The front end is the Next.js app in web/. It runs on its own port, owns every
 * page URL — /dashboard, /login, /review, no file extensions anywhere — and
 * proxies /api/* here from its own origin, so the session cookie travels with
 * every call exactly as it did when one server did both jobs.
 *
 * The page auth gate that used to live below now has a counterpart in
 * web/proxy.ts. This one still stands: it is what actually protects the
 * data, and it is unchanged.
 */

/* ---------------- Authentication ---------------- */

// Reachable without a session: the endpoints the login and first-run setup
// pages post to. Everything else requires a signed-in user.
//
// The pages themselves are no longer listed here — they are Next routes now and
// never reach this server. What they call still is.
const PUBLIC_PATHS = new Set([
  '/api/auth/status',
  '/api/auth/login',
  '/api/auth/setup',
  // Whoever needs these is by definition unable to sign in. The token in the
  // reset link is the entire credential, and it is single-use, expiring and
  // stored only as a hash — see /api/auth/reset.
  '/api/auth/forgot',
  '/api/auth/reset',
]);

// The endpoints a shared review link calls. This is the one part of the app a
// person without an account can reach, so it is a prefix rather than a member
// of the set above, and the rules that make it safe live with the routes:
//
//   - the token in the path is the entire credential, and is checked on every
//     request; a bad one is rate-limited like a bad password
//   - the response is an allow-list built by lib/reviews.js publicReview(), so
//     nothing about the site, the run or the account behind it can leak
//   - writes are capped per address, and refused outright once the review is
//     paused, closed, or past its deadline
//
// Matched with a trailing slash so it cannot be widened by a path that merely
// starts with the same letters — `/api/reviews`, the authenticated list, is not
// covered by it.
// `/api/site-proxy/` is the whole reviewed site served from a hostname of its
// own — see lib/siteproxy.js. The key in the path is the credential, exactly as
// the token is for a review, and the origin it may reach is fixed by the review
// rather than taken from the request.
// `/api/auth/reset/<token>` is the "is this link still good?" check the reset
// page makes before showing its form. A prefix rather than a member of the set
// above because the token is in the path.
// `/api/comparepage/<key>` is the Compare pane's proxied page. Public for the
// same reason a review page is: the frame is on a second origin and carries no
// session cookie, so the key in the path is the entire credential. Note the
// trailing slash — the POST that *mints* a key is `/api/comparepage` with no
// slash, so it stays behind the session and the Compare feature gate.
const PUBLIC_PREFIXES = ['/api/review/', '/api/site-proxy/', '/api/auth/reset/', '/api/comparepage/'];

const isPublicPath = (p) => PUBLIC_PATHS.has(p) || PUBLIC_PREFIXES.some((pre) => p.startsWith(pre));

const wantsHtml = (req) =>
  req.method === 'GET' && String(req.headers.accept || '').includes('text/html');

// Resolve the session cookie. `user` is null for a missing, expired, revoked or
// deactivated session — see db.getSessionUser.
const readSession = (req) => {
  const sid = readCookie(req, SESSION_COOKIE);
  return { sid, user: sid ? db.getSessionUser(sid) : null };
};

app.use((req, res, next) => {
  if (isPublicPath(req.path)) return next();

  const { sid, user } = readSession(req);

  if (user) {
    req.user = user;
    req.sid = sid;
    // Rolling expiry, but only rewritten once the session is past halfway —
    // the dashboard polls every few seconds and would otherwise cause a
    // database write and a Set-Cookie header on every single poll.
    const remaining = new Date(user.expiresAt).getTime() - Date.now();
    if (remaining < SESSION_TTL_MS / 2) {
      const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
      db.touchSession(sid, expiresAt);
      res.setHeader('Set-Cookie', sessionCookie(sid, { secure: isSecureRequest(req) }));
    }
    return next();
  }

  const needsSetup = db.countUsers() === 0;
  if (wantsHtml(req)) {
    res.redirect(needsSetup ? '/setup' : '/login');
    return;
  }
  res.status(401).json({ error: 'Not signed in', needsSetup });
});

// Reject state-changing requests that aren't JSON. Combined with the
// SameSite=Lax session cookie (which browsers withhold from cross-site POSTs),
// this closes off CSRF: a cross-origin form cannot set this content type.
app.use((req, res, next) => {
  // Review endpoints are deliberately *not* exempt, even though they carry no
  // session cookie for a cross-site form to borrow: demanding JSON means a
  // token that leaks into someone's browser history still can't be spent by an
  // auto-submitting form on an unrelated page.
  // The site proxy is exempt: the bodies are the reviewed site's own — a search
  // form, an add-to-cart — and demanding JSON of them would break every form on
  // every site. Nothing of ours is reachable through it: the key in the path
  // picks a review, and the origin it may reach is fixed by that review.
  if (carriesSiteBody(req.path)) return next();
  if (['POST', 'PATCH', 'PUT', 'DELETE'].includes(req.method) && !PUBLIC_PATHS.has(req.path)) {
    // The media type itself, not a substring of the header. `text/plain;
    // x=application/json` contains the words but is a type a cross-site page may
    // send without a preflight, so a substring test let it straight through.
    const ct = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (req.method !== 'DELETE' && ct !== 'application/json') {
      res.status(415).json({ error: 'Expected Content-Type: application/json' });
      return;
    }
  }
  next();
});

/* ---------------- Switched-off features ----------------
 *
 * A super admin can turn whole areas off from Administration → Menu & access.
 * This is where that decision is actually enforced, and it is one gate rather
 * than a guard repeated on thirty routes: lib/features.js says which paths each
 * feature owns, so an endpoint added to a feature later is covered the moment it
 * is listed there, and cannot be forgotten.
 *
 * Above the routes on purpose. Hiding the sidebar item is decoration — a
 * bookmark, a hand-typed ?panel=, or a fetch from devtools would otherwise walk
 * straight in — and this refuses all three, for a super admin as much as for
 * anybody else, because "off" was asked for globally rather than per person.
 */
const hiddenFeatures = () => readHidden(db.getSetting(MENU_SETTING));

app.use((req, res, next) => {
  // Guest review links and the site proxy are never part of a feature (see
  // lib/features.js), but they are also the one thing here a stranger may
  // reach, so they are waved through before any lookup rather than relying on
  // the patterns to keep missing them.
  if (isPublicPath(req.path)) return next();
  const blocked = blockedFeature(req.path, hiddenFeatures());
  if (blocked) {
    res.status(403).json({
      error: `${FEATURE_LABELS[blocked] || 'That area'} is switched off. A super admin can turn it back on under Menu & access.`,
      featureOff: blocked,
    });
    return;
  }
  next();
});

/* ---------------- Per-account grants ----------------
 *
 * Six of the areas can be handed to a plain account one at a time, from the
 * Users panel (see GRANTABLE in lib/features.js). This is the gate for them,
 * and it is built from the same path map as the switch above — so an endpoint
 * belongs to an area once, in one place, and is covered by both.
 *
 * Deliberately *not* a per-route `requireSuperAdmin`, which is what these
 * endpoints carried before grants existed: the question is no longer "are you
 * an admin" but "do you hold this area", and a super admin holds all of them
 * implicitly. The three administration areas — Users, Menu & access, the reset
 * queue — are not grantable and keep their explicit gate, because for those the
 * question really is the role.
 *
 * Runs after the switch, so a switched-off area answers "switched off" rather
 * than "not yours" even to somebody who holds the grant. That is the more
 * useful of the two: one is a decision about the install, the other about them.
 */
app.use((req, res, next) => {
  if (isPublicPath(req.path)) return next();
  const needed = requiredPermission(req.path);
  if (!needed || isSuperAdmin(req.user)) return next();
  if (readPermissions(req.user && req.user.permissions).has(needed)) return next();
  res.status(403).json({
    error: `${FEATURE_LABELS[needed] || 'That area'} is not part of your access. A super admin can add it under Users.`,
    needsPermission: needed,
  });
});

// Nothing static is served from here any more: every page and every asset
// belongs to the Next app in web/.

/* ---------------- Auth endpoints ---------------- */

// What the browser is told about the signed-in account. Deliberately not the
// whole row — session expiry and the password hash are nobody's business.
const publicUser = (user) => ({ id: user.id, username: user.username, role: user.role });

app.get('/api/auth/status', (req, res) => {
  const { user } = readSession(req);
  res.json({
    user: user ? publicUser(user) : null,
    needsSetup: db.countUsers() === 0,
    // Which areas are switched off, answered here rather than from an endpoint
    // of its own: every signed-in page already asks this before it renders, and
    // the sidebar is built from the reply. A second request would mean the menu
    // painting every item and then dropping some a moment later.
    //
    // Only for a signed-in caller. It tells a stranger nothing dangerous, but
    // the login page has no menu to build and no business knowing.
    hiddenMenu: user ? [...hiddenFeatures()] : [],
    // The areas this account holds, with a super admin's filled in as all of
    // them — the sidebar asks "may I show this?" and should not have to know
    // that the role is a special case. Same reason as hiddenMenu for it riding
    // along here: the menu is built from this one reply.
    permissions: user ? [...permissionsFor(user, user.permissions)] : [],
  });
});

const isSuperAdmin = (user) => !!user && user.role === db.SUPERADMIN;

// Gate for anything only the super admin may do — currently acting on password
// reset requests and changing who else is a super admin.
function requireSuperAdmin(req, res, next) {
  if (!isSuperAdmin(req.user)) {
    res.status(403).json({ error: 'Only a super admin can do that' });
    return;
  }
  next();
}

function signIn(req, res, userId) {
  const sid = newSessionId();
  db.createSession({
    id: sid,
    userId,
    expiresAt: new Date(Date.now() + SESSION_TTL_MS).toISOString(),
    ip: req.ip,
    userAgent: req.headers['user-agent'],
  });
  db.touchLogin(userId);
  res.setHeader('Set-Cookie', sessionCookie(sid, { secure: isSecureRequest(req) }));
}

// First-run only: create the initial account. Permanently closed once any user
// exists, so it can never be used to add a second back-door account.
app.post('/api/auth/setup', (req, res) => {
  if (db.countUsers() > 0) {
    res.status(409).json({ error: 'Setup has already been completed — sign in instead' });
    return;
  }
  const username = bodyStr(req, 'username').trim();
  const password = bodyStr(req, 'password');
  const nameErr = validateUsername(username);
  if (nameErr) {
    res.status(400).json({ error: nameErr });
    return;
  }
  const pwErr = validatePassword(password, username);
  if (pwErr) {
    res.status(400).json({ error: pwErr });
    return;
  }
  // Required here for the same reason as everywhere else: it is the credential.
  // The first account is no exception — a super admin who cannot reset their own
  // password is the account that ends up needing the server's command line.
  const email = readEmail(req, res);
  if (email === null) return;
  // The very first account is the super admin — otherwise nobody could manage
  // users, hand out grants or switch areas of the app off.
  const user = db.createUser({
    username,
    email,
    passwordHash: hashPassword(password),
    role: db.SUPERADMIN,
  });
  signIn(req, res, user.id);
  res.status(201).json({ user: publicUser(user) });
});

app.post('/api/auth/login', (req, res) => {
  const email = bodyStr(req, 'email').trim();
  const password = bodyStr(req, 'password');
  const keys = rateLimitKeys(req.ip, email);

  const limited = checkRateLimit(keys);
  if (limited.locked) {
    tooManyAttempts(res, limited, 'Too many failed attempts.');
    return;
  }

  const row = email ? db.getUserByEmailForLogin(email) : null;
  const ok = row && row.is_active && verifyPassword(password, row.password_hash);

  if (!ok) {
    recordFailure(keys);
    // Deliberately identical for unknown address, wrong password and disabled
    // account — anything more specific turns this into a way to find out which
    // addresses hold an account here.
    res.status(401).json({ error: 'Incorrect email or password' });
    return;
  }

  clearFailures(keys);
  signIn(req, res, row.id);
  res.json({ user: publicUser(row) });
});

/* ---------------- Forgotten passwords ---------------- */

// Only the hash of a token is stored, so a copy of data.db is not a set of live
// reset links. SHA-256 rather than scrypt on purpose: this is a 256-bit random
// value, not a password, so there is nothing to brute-force and no reason to
// make every verification cost 100ms.
const hashToken = (token) => createHash('sha256').update(String(token)).digest('hex');

// "I forgot my password". Mints a single-use token, stores its hash and emails
// the link.
//
// The reply is deliberately identical whether or not the address has an account
// — this endpoint is unauthenticated, and a distinct "no such account" would
// turn it into a way to test which addresses are registered. That also means a
// failed send cannot be reported to the caller: it is logged loudly instead, and
// mail is checked at startup and from the Alerts panel so it is not discovered
// here.
app.post('/api/auth/forgot', async (req, res) => {
  const email = bodyStr(req, 'email').trim();
  const generic = {
    ok: true,
    message: 'If that address has an account, a link to choose a new password is on its way to it.',
  };

  // Rate limited on its own keys so that hammering this cannot lock out the
  // login form (and vice versa).
  const keys = rateLimitKeys(`forgot:${req.ip}`, email && `forgot:${email}`);
  const limited = checkRateLimit(keys);
  if (limited.locked) {
    tooManyAttempts(res, limited, 'Too many requests.');
    return;
  }
  recordFailure(keys);

  if (!email) {
    res.status(400).json({ error: 'Enter your email address' });
    return;
  }

  const row = db.getUserByEmailForLogin(email);
  // A disabled account gets the same silence as an unknown one. Somebody whose
  // access was revoked must not be able to reset their way back in.
  if (!row || !row.is_active) {
    res.json(generic);
    return;
  }

  if (!mailConfigured()) {
    // Still the generic reply — the caller learns nothing either way — but this
    // is the one failure an operator has to see.
    console.error(
      `[forgot] No mail server is set up, so no reset link could be sent to ${row.email}. ` +
        `Set one under Administration → Settings, or set a password with: npm run reset-password`
    );
    res.json(generic);
    return;
  }

  const token = randomBytes(32).toString('base64url');
  db.createResetToken({
    userId: row.id,
    tokenHash: hashToken(token),
    expiresAt: new Date(Date.now() + RESET_TOKEN_TTL_MS).toISOString(),
    ip: req.ip,
  });

  try {
    await sendResetEmail({
      to: row.email,
      username: row.username,
      link: resetLink(token),
      ttlMs: RESET_TOKEN_TTL_MS,
    });
  } catch (err) {
    console.error(`[forgot] Could not send a reset email to ${row.email}:`, err && err.message ? err.message : err);
  }
  res.json(generic);
});

// Is this link still good? Asked by the reset page before it shows the form, so
// an expired link fails up front rather than after somebody has typed and
// confirmed a new password.
app.get('/api/auth/reset/:token', (req, res) => {
  const row = db.getResetTokenUser(hashToken(req.params.token || ''));
  if (!row) {
    res.status(400).json({ valid: false, error: 'This link has expired or has already been used.' });
    return;
  }
  // The username is safe to return — whoever holds this token already has the
  // account's mailbox — and the page greets them with it, which is also the
  // signal that the link belongs to the account they expected.
  res.json({ valid: true, username: row.username });
});

// Spend the token and set the new password.
app.post('/api/auth/reset', (req, res) => {
  const token = bodyStr(req, 'token');
  const password = bodyStr(req, 'password');

  // Guessing a 256-bit token is not a realistic attack, but an unauthenticated
  // endpoint that hashes and queries on every call should not be free either.
  const keys = rateLimitKeys(`reset:${req.ip}`);
  const limited = checkRateLimit(keys);
  if (limited.locked) {
    tooManyAttempts(res, limited, 'Too many attempts.');
    return;
  }

  const row = db.getResetTokenUser(hashToken(token));
  if (!row) {
    recordFailure(keys);
    res.status(400).json({ error: 'This link has expired or has already been used. Request a new one.' });
    return;
  }

  const pwErr = validatePassword(password, row.username);
  if (pwErr) {
    // Not a failed attempt — the link was good, the password was weak. Counting
    // it would lock somebody out of their own reset for typing a short one.
    res.status(400).json({ error: pwErr });
    return;
  }

  // Conditional on the token still being unused, so two tabs submitting the same
  // link cannot both set a password.
  if (!db.useResetToken(row.id)) {
    res.status(400).json({ error: 'This link has already been used. Request a new one.' });
    return;
  }

  db.setUserPassword(row.user_id, hashPassword(password));
  // Every session for this account goes, with no exception for the caller —
  // they are not signed in yet, and if the reset was triggered because somebody
  // else had got in, this is what removes them.
  db.deleteUserSessions(row.user_id);
  clearFailures(keys);
  clearFailures(rateLimitKeys(req.ip, row.email));
  res.json({ ok: true });
});

app.post('/api/auth/logout', (req, res) => {
  if (req.sid) db.deleteSession(req.sid);
  res.setHeader('Set-Cookie', clearCookie({ secure: isSecureRequest(req) }));
  res.json({ ok: true });
});

// Change your own password. Requires the current one, and signs out every other
// device holding a session for this account.
app.post('/api/auth/password', (req, res) => {
  const current = bodyStr(req, 'currentPassword');
  const next = bodyStr(req, 'newPassword');
  // By id: the session already says who this is, and a lookup by name would be
  // a second thing that has to stay true about the row.
  const row = db.getUserWithHash(req.user.id);
  if (!row || !verifyPassword(current, row.password_hash)) {
    res.status(401).json({ error: 'Current password is incorrect' });
    return;
  }
  const pwErr = validatePassword(next, req.user.username);
  if (pwErr) {
    res.status(400).json({ error: pwErr });
    return;
  }
  db.setUserPassword(req.user.id, hashPassword(next));
  db.deleteUserSessions(req.user.id, req.sid);
  res.json({ ok: true });
});

/* ---------------- Menu & access ---------------- */

// Switch whole areas of the app off. Reading the list is /api/auth/status's job
// — every page needs it to build its sidebar — so this endpoint only writes.
app.post('/api/menu', requireSuperAdmin, (req, res) => {
  const body = req.body || {};
  if (!Array.isArray(body.hidden)) {
    res.status(400).json({ error: 'Send `hidden` as an array of feature keys' });
    return;
  }
  // Keys that are not switchable features are dropped rather than refused, and
  // the stored list is echoed back so the panel shows what actually happened.
  // The ones that matter are Dashboard, Users and this panel: they are absent
  // from lib/features.js on purpose, and a request to hide one must not be able
  // to look as though it worked.
  const hidden = sanitiseHidden(body.hidden);
  db.setSetting(MENU_SETTING, JSON.stringify(hidden));
  res.json({ hidden, hideable: HIDEABLE });
});

/* ---------------- User management ---------------- */

// A row as the Users panel reads it. `permissions` goes out as an array rather
// than the raw JSON column, and it is the *stored* list even for a super admin —
// who holds everything regardless. Sending the effective set instead would
// overwrite the grants underneath, so demoting somebody would silently hand them
// every area they had never been given.
const userRow = (u) => ({ ...u, permissions: [...readPermissions(u.permissions)] });

// The address this account signs in with and receives a reset link at, so it is
// required and has to be unique. Returns null after answering the request when
// it is not usable — callers check for null and return.
//
// The shape test is deliberately loose. The full grammar for a valid address is
// famously baroque, an over-strict check rejects real addresses, and the thing
// that actually proves an address works is a message arriving at it.
function readEmail(req, res, id = null) {
  const raw = bodyStr(req, 'email').trim();
  if (!raw) {
    res.status(400).json({ error: 'Enter an email address — it is what this account signs in with' });
    return null;
  }
  if (raw.length > 200) {
    res.status(400).json({ error: 'Email must be at most 200 characters' });
    return null;
  }
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(raw)) {
    res.status(400).json({ error: `"${raw}" is not a valid email address` });
    return null;
  }
  // Ignoring case, and ignoring this account's own address when editing it.
  const clash = db.userByEmail(raw, id);
  if (clash) {
    res.status(409).json({ error: `${clash.username} already uses that email address` });
    return null;
  }
  return raw;
}

// Who may sign in is a super admin's business, and so is the sign-in history
// this returns: a plain account gets the dashboard and whatever it was given.
app.get('/api/users', requireSuperAdmin, (req, res) => {
  res.json({
    users: db.listUsers().map(userRow),
    me: req.user.id,
    isSuperAdmin: isSuperAdmin(req.user),
    // What the picker in the panel may offer. Sent rather than hard-coded in the
    // web app so the two cannot disagree about which areas are grantable.
    grantable: GRANTABLE,
    // So the panel can mark a grant that is currently moot — the area is
    // switched off install-wide, and the grant will do nothing until it is back.
    hiddenMenu: [...hiddenFeatures()],
  });
});

app.post('/api/users', requireSuperAdmin, (req, res) => {
  const username = bodyStr(req, 'username').trim();
  const password = bodyStr(req, 'password');
  const nameErr = validateUsername(username);
  if (nameErr) {
    res.status(400).json({ error: nameErr });
    return;
  }
  const pwErr = validatePassword(password, username);
  if (pwErr) {
    res.status(400).json({ error: pwErr });
    return;
  }
  if (db.getUserByUsername(username)) {
    res.status(409).json({ error: `User "${username}" already exists` });
    return;
  }
  const email = readEmail(req, res);
  if (email === null) return;
  // Role is optional and defaults to a plain user, so older callers that don't
  // send it keep working. The check that only a super admin may hand out super
  // admin is now the route's, not this line's.
  const role = bodyStr(req, 'role') === db.SUPERADMIN ? db.SUPERADMIN : 'user';
  // Nothing granted unless asked for. A new account starts with the dashboard
  // and its own password, which is the least that is useful and the most that
  // can be assumed.
  const permissions = sanitisePermissions(req.body && req.body.permissions);
  const user = db.createUser({
    username,
    passwordHash: hashPassword(password),
    role,
    permissions,
    email,
  });
  res.status(201).json(userRow(user));
});

// Enable/disable an account, change its role, or edit what it may reach and the
// address it is contactable at. Disabling also drops its sessions, so access is
// revoked immediately rather than whenever the session happens to expire.
//
// Each field is applied only if it was sent, so the panel's inline editor can
// save an email without touching the grants and the role dropdown can change a
// role without clearing either.
app.patch('/api/users/:id', requireSuperAdmin, (req, res) => {
  const id = idParam(req);
  const target = orNotFound(res, db.getUser(id), 'User');
  if (!target) return;

  const body = req.body || {};
  const fields = ['enabled', 'role', 'permissions', 'email'];
  if (!fields.some((f) => f in body)) {
    res.status(400).json({ error: 'Nothing to update' });
    return;
  }

  // Before anything is written: a clash or a malformed address must not leave
  // half the patch applied.
  let email;
  if ('email' in body) {
    email = readEmail(req, res, id);
    if (email === null) return;
  }

  if ('permissions' in body) {
    // Grants are kept even for a super admin, who does not consult them while
    // they hold the role. That way a demotion returns them to what they had
    // rather than to nothing.
    db.setUserPermissions(id, sanitisePermissions(body.permissions));
  }

  if (email !== undefined) db.setUserEmail(id, email);

  if ('role' in body) {
    const role = body.role === db.SUPERADMIN ? db.SUPERADMIN : 'user';
    // Losing the last super admin would leave reset requests with nobody to
    // action them — and no way in the UI to appoint a replacement.
    if (role !== db.SUPERADMIN && target.role === db.SUPERADMIN && db.countActiveSuperAdmins() <= 1) {
      res.status(400).json({ error: 'At least one active super admin must remain' });
      return;
    }
    db.setUserRole(id, role);
  }

  if ('enabled' in body) {
    const enabled = !!body.enabled;
    if (!enabled) {
      if (id === req.user.id) {
        res.status(400).json({ error: 'You cannot disable your own account' });
        return;
      }
      if (db.listUsers().filter((u) => u.is_active).length <= 1) {
        res.status(400).json({ error: 'At least one active account must remain' });
        return;
      }
      // Re-read: a role change in this same request has already been applied, so
      // demote-and-disable together must be judged on the role they now hold.
      if (db.getUser(id).role === db.SUPERADMIN && db.countActiveSuperAdmins() <= 1) {
        res.status(400).json({ error: 'At least one active super admin must remain' });
        return;
      }
    }
    db.setUserActive(id, enabled);
    if (!enabled) db.deleteUserSessions(id);
  }

  res.json(userRow(db.getUser(id)));
});

app.delete('/api/users/:id', requireSuperAdmin, (req, res) => {
  const id = idParam(req);
  const target = orNotFound(res, db.getUser(id), 'User');
  if (!target) return;

  if (id === req.user.id) {
    res.status(400).json({ error: 'You cannot delete your own account' });
    return;
  }
  if (db.listUsers().length <= 1) {
    res.status(400).json({ error: 'At least one account must remain' });
    return;
  }
  if (target.role === db.SUPERADMIN && db.countActiveSuperAdmins() <= 1) {
    res.status(400).json({ error: 'At least one active super admin must remain' });
    return;
  }
  db.deleteUser(id);
  res.json({ ok: true });
});

// Set someone else's password directly. People reset their own by email now, so
// this is the break-glass path: mail is down, or somebody has lost access to the
// mailbox itself. Deliberately not usable on yourself — /api/auth/password is
// the route for that, and it demands your current password first.
app.post('/api/users/:id/password', requireSuperAdmin, (req, res) => {
  const id = idParam(req);
  const target = orNotFound(res, db.getUser(id), 'User');
  if (!target) return;

  if (id === req.user.id) {
    res.status(400).json({ error: 'Use the 🔑 Password page to change your own password' });
    return;
  }
  const password = bodyStr(req, 'password');
  const pwErr = validatePassword(password, target.username);
  if (pwErr) {
    res.status(400).json({ error: pwErr });
    return;
  }
  db.setUserPassword(id, hashPassword(password));
  db.deleteUserSessions(id);
  res.json({ ok: true, username: target.username });
});

/* ---------------- Mail ---------------- */

// `GET /api/password-requests` and its resolve/reject siblings lived here.
//
// They were the forgotten-password queue from before this app could send mail:
// somebody filed a request, a super admin set a new password and passed it on in
// person. People reset their own by email now — see /api/auth/forgot — so the
// queue, its table and the panel that showed it are gone. What remains of the
// manual route is `POST /api/users/:id/password` above, kept for when mail is
// down or a mailbox is unreachable.

/**
 * What is wrong with a mail server name, or null if it looks usable.
 *
 * Exists because the panel let `smtp@gmail.com` through — a `.` typed as an `@`
 * — and the only feedback was `getaddrinfo EAI_FAIL` from the DNS resolver,
 * hours later, when somebody pressed the test button. A wrong hostname is
 * worth catching at the point it is typed, and the common slips all have a
 * better answer than "not valid".
 */
function smtpHostProblem(host) {
  const scheme = /^[a-z][a-z0-9+.-]*:\/\//i;
  if (scheme.test(host)) {
    const bare = host.replace(scheme, '').replace(/[/:].*$/, '');
    return `Enter the server name on its own — "${bare}" rather than a web address.`;
  }
  if (/\s/.test(host)) return 'A server name cannot contain spaces.';
  if (host.includes('@')) {
    // Almost always a dot typed as an @, and the fix is worth naming.
    return `"${host}" is an email address, not a server name. Did you mean "${host.replace('@', '.')}"?`;
  }
  if (host.includes('/')) return 'Enter the server name on its own, with no path after it.';
  if (host.includes(':')) return 'Enter the server name on its own — the port has its own box.';
  if (!/^[a-z0-9.-]+$/i.test(host)) return `"${host}" is not a valid server name.`;
  if (!host.includes('.') && host !== 'localhost') {
    return `"${host}" does not look like a server name — they usually look like smtp.example.com.`;
  }
  return null;
}

/**
 * Whether this username can work with this server.
 *
 * Only the providers that are unambiguous about it. An unauthenticated relay
 * has no username at all, and SendGrid's is the literal word "apikey", so there
 * is no general rule here — but the big hosted mailboxes all want the full
 * address, and "govind" against smtp.gmail.com comes back as a bare
 * `535-5.7.8 BadCredentials` that reads like a wrong password.
 */
function smtpCredentialProblem(host, user) {
  if (!user || user.includes('@')) return null;
  const providers = [
    [/(^|\.)(gmail|googlemail|google)\.com$/i, 'Gmail and Google Workspace'],
    [/(^|\.)(office365|outlook|hotmail|live)\.com$/i, 'Microsoft 365'],
    [/(^|\.)zoho\.(com|eu|in)$/i, 'Zoho Mail'],
  ];
  for (const [pattern, name] of providers) {
    if (pattern.test(host)) {
      return `${name} need the full email address in the Email box, not just "${user}".`;
    }
  }
  return null;
}

// The Settings panel's whole payload: the mail server, where reset links point,
// and what is wrong if anything. Super admin only, and not behind a grant —
// this is where the route back into a locked-out account is configured, so it
// sits with Users and Menu & access rather than among the switchable areas.
//
// Never includes the SMTP password. It goes out to the mail server and nowhere
// else; the panel is told only whether one is set.
app.get('/api/mail', requireSuperAdmin, (req, res) => {
  res.json(mailStatus());
});

// Save what the panel sent. Only the fields present are written, so the form
// can save the address without being made to retype the password.
app.post('/api/mail', requireSuperAdmin, (req, res) => {
  const body = req.body || {};
  const patch = {};

  // Each field is read, trimmed and checked before anything is written — a
  // rejected port must not leave a half-applied host behind.
  if ('host' in body) {
    const host = bodyStr(req, 'host').trim();
    const problem = host && smtpHostProblem(host);
    if (problem) {
      res.status(400).json({ error: problem });
      return;
    }
    patch.host = host;
  }
  if ('user' in body) patch.user = bodyStr(req, 'user').trim();
  if ('from' in body) patch.from = bodyStr(req, 'from').trim();

  if ('port' in body) {
    const port = String(body.port ?? '').trim();
    if (port && !(Number(port) >= 1 && Number(port) <= 65535)) {
      res.status(400).json({ error: `"${port}" is not a port number` });
      return;
    }
    patch.port = port;
  }

  if ('secure' in body) {
    // Three states, not two: on, off, and "decide from the port", which is the
    // default and what most people should leave it at.
    const secure = String(body.secure ?? '').trim().toLowerCase();
    if (!['', 'auto', 'on', 'off'].includes(secure)) {
      res.status(400).json({ error: 'TLS must be auto, on or off' });
      return;
    }
    patch.secure = secure === 'auto' ? '' : secure === 'on' ? '1' : secure === 'off' ? '0' : '';
  }

  if ('appUrl' in body) {
    const raw = bodyStr(req, 'appUrl').trim();
    if (raw) {
      let parsed;
      try {
        parsed = new URL(raw);
      } catch {
        parsed = null;
      }
      // This is what every reset link is built from. A typo here is a link
      // nobody can open, found out about by somebody already locked out.
      if (!parsed || !['http:', 'https:'].includes(parsed.protocol)) {
        res.status(400).json({ error: `"${raw}" is not a valid http(s) address` });
        return;
      }
    }
    patch.appUrl = raw;
  }

  // An empty password field means "leave it alone", because the panel is never
  // sent the current one and so cannot send it back. Clearing is its own
  // explicit action.
  if (body.clearPassword) patch.pass = '';
  else if (typeof body.password === 'string' && body.password !== '') patch.pass = body.password;

  if (!Object.keys(patch).length) {
    res.status(400).json({ error: 'Nothing to update' });
    return;
  }

  // Checked against what the settings will actually *be*, not only what this
  // request carried — changing the server alone can invalidate a username
  // saved earlier, and the panel saves one field at a time.
  const credentials = smtpCredentialProblem(
    'host' in patch ? patch.host : mailSetting('host'),
    'user' in patch ? patch.user : mailSetting('user')
  );
  if (credentials) {
    res.status(400).json({ error: credentials });
    return;
  }

  const refused = saveMailSettings(patch);
  res.json({ ...mailStatus(), refused });
});

// Prove it works, rather than finding out when somebody is locked out. Sends to
// the caller's own address so this cannot be used to mail anybody else.
app.post('/api/mail/test', requireSuperAdmin, async (req, res) => {
  if (!mailConfigured()) {
    res.status(400).json({ error: 'No mail server is set up yet — fill in the server details first.' });
    return;
  }
  const me = db.getUser(req.user.id);
  try {
    await verifyMail();
    await sendTestEmail(me.email);
    res.json({ ok: true, sentTo: me.email });
  } catch (err) {
    const message = err && err.message ? err.message : String(err);
    console.error('[mail test] failed:', message);
    res.status(502).json({ error: explainMailFailure(err) });
  }
});

// Where does the traffic stop? Dials the saved server from this machine on the
// saved port and on 587 and 465, and says what each address answered. For the
// failure the test email can only call a timeout — and the network that
// matters is this server's, which nobody can test from their own laptop.
// Sends no credentials and records nothing.
app.post('/api/mail/diagnose', requireSuperAdmin, async (req, res) => {
  if (!mailConfigured()) {
    res.status(400).json({ error: 'No mail server is set up yet — fill in the server details first.' });
    return;
  }
  try {
    res.json(await diagnoseMailConnection());
  } catch (err) {
    res.status(500).json({ error: `The check could not run: ${err.message}` });
  }
});

// `GET /api/run` and `POST /api/report.xlsx` lived here.
//
// They were the ad-hoc single-run tester: an SSE stream that crawled a URL
// nobody had registered, and an Excel endpoint that took the whole result set
// back from the browser to build a workbook from it. Both are gone with the page
// that was their only caller. A run now belongs to a site, which is what gives
// it a version, a history and a diff against last time.
//
// The equivalents for a registered site, all still here:
//   POST /api/sites/:id/run          start a run
//   GET  /api/runs/state             what is running or queued
//   GET  /api/runs/:id/report.xlsx   the workbook, built from stored results

// Compare view: is a URL embeddable in an iframe from our origin?
app.get('/api/framecheck', async (req, res) => {
  const url = req.query.url;
  if (!url) {
    res.status(400).json({ error: 'Missing url' });
    return;
  }
  const result = await checkFramable(url);
  res.json(result);
});

// Compare view: full-page screenshot of a URL at a given viewport width.
app.get('/api/screenshot', async (req, res) => {
  const url = req.query.url;
  if (!url) {
    res.status(400).json({ error: 'Missing url' });
    return;
  }
  const width = Math.min(parseInt(req.query.width, 10) || 1440, 3840);
  const fullPage = req.query.full !== '0';
  try {
    const buf = await captureScreenshot({ url, width, fullPage });
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'no-cache');
    // res.end rather than res.send: no ETag, so the Compare view always gets
    // the shot it just asked for rather than a 304 against a stale one.
    res.end(buf);
  } catch (err) {
    res.status(500).json({ error: `Screenshot failed: ${err.message}` });
  }
});

/* ---------------- Compare view: the live page pane ----------------
 *
 * The pane used to frame the site directly. That works right up until the site
 * asks a question before it will show itself — a currency picker, a country
 * chooser, a consent wall — because a cross-origin frame cannot answer one.
 * Measured on sofasbysaxon.simuldigital.agency: `document.cookie` writes inside
 * the frame silently fail (third-party cookies), so clicking "British Pound"
 * changed nothing, reloading brought the modal straight back, and every click
 * aimed at the page landed on the overlay instead. Behind that one sat a second
 * gate with the same problem. The pane was unusable and nothing in it could be
 * compared against a design.
 *
 * Serving the document through us fixes it, but not by making the gate
 * answerable — measured through the proxy, `document.cookie` writes still fail,
 * because the frame is still a different *site* from the app that frames it and
 * third-party cookie rules go by site rather than origin. What changes is that
 * the HTML now passes through us, so the entry-gate rule the captures already
 * use can be injected into it — see lib/gates.js. The gate is not answered; it
 * is taken down, and there is nothing left to answer.
 *
 * (Where PROXY_ORIGIN names a sibling subdomain of the app's own domain the two
 * are the same site and the site's storage does work, which is worth having for
 * everything else on the page. It is not what makes this work.)
 *
 * Two routes, because the frame is on a different origin and therefore carries
 * no session cookie: one signed-in call to mint a key, and one key-authorised
 * call to serve. Exactly the shape the review proxy has, for exactly the same
 * reason.
 */

// Keys live in memory for half an hour — see lib/comparelink.js. A Compare is
// two URLs typed into a form and looked at; nothing about it should outlive the
// process.
const compareLinks = createLinkStore();

// Mint a key for a page URL. Signed in, and behind the Compare feature gate
// like the rest of the view.
app.post('/api/comparepage', (req, res) => {
  let target;
  try {
    target = new URL(String((req.body && req.body.url) || ''));
  } catch {
    res.status(400).json({ error: 'Missing or invalid url' });
    return;
  }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    res.status(400).json({ error: 'Only http and https pages can be framed' });
    return;
  }

  const distinct = proxyOrigin(originOf(req));
  if (!distinct) {
    // Without a second origin the proxied document would be same-origin with
    // this app, and the framed site's own JavaScript could then read the app's
    // DOM and call its API with a signed-in admin's cookies. There is no
    // version of that worth a tidier pane, so this refuses and the pane stays
    // on the direct frame. See proxyOrigin() in lib/proxy.js: on a development
    // machine it is free (localhost and 127.0.0.1 are two origins served by one
    // process); anywhere else PROXY_ORIGIN has to name a second hostname.
    res.status(409).json({
      error:
        'No separate origin is configured to serve framed pages from, so the page is shown ' +
        'directly and its pop-ups cannot be cleared. Set PROXY_ORIGIN to a second hostname ' +
        'pointing at this app.',
    });
    return;
  }

  res.json({ url: `${distinct}/api/comparepage/${compareLinks.remember(target.href)}` });
});

// Serve it. Public by path prefix, because the key *is* the credential — the
// same arrangement as a review share token, and the same 124 bits behind it.
//
// No rate limiter on a bad key, unlike a review token: these are mintable only
// by a signed-in account, expire in half an hour, and are never written down
// anywhere, so there is no long-lived secret here for guessing to be worth.
app.get('/api/comparepage/:key', async (req, res) => {
  const pageUrl = compareLinks.lookup(req.params.key);
  if (!pageUrl) {
    res.status(404);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(expiredPreviewPage());
    return;
  }

  let target;
  try {
    // The SSRF guard, and the whole of it: resolveTarget refuses anything that
    // is not on the origin of the page being compared. A link followed inside
    // the frame arrives as ?u= and is checked the same way.
    target = resolveTarget(pageUrl, req.query.u);
  } catch (err) {
    res.status(err instanceof InvalidTarget ? 400 : 500).json({ error: err.message });
    return;
  }

  let upstream;
  try {
    upstream = await fetch(target.href, {
      redirect: 'follow',
      headers: {
        // The same UA the capture uses, so the pane and the screenshot beside
        // it are served the same markup.
        'User-Agent': UA,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': String(req.headers['accept-language'] || 'en-GB,en;q=0.9'),
      },
      signal: AbortSignal.timeout(30000),
    });
  } catch (err) {
    res.status(502).json({
      error:
        err.name === 'TimeoutError'
          ? 'The page took too long to load'
          : `Could not load the page: ${err.message}`,
    });
    return;
  }

  if (!landedOnSameOrigin(pageUrl, upstream.url)) {
    res.status(400).json({ error: 'That page redirected off the site being compared' });
    return;
  }

  const type = upstream.headers.get('content-type') || '';
  if (!/^text\/html|application\/xhtml\+xml/i.test(type)) {
    res.redirect(302, target.href);
    return;
  }

  const html = await upstream.text().catch(() => '');

  // A framework that routes in the browser cannot be served from a different
  // address than it was built for — see looksClientRouted(). The pane can still
  // show the site directly; it just cannot have its gates cleared.
  if (looksClientRouted(html)) {
    res.status(200);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.send(cannotProxyPage({ url: target.href, framable: true }));
    return;
  }

  const rewritten = rewriteHtml(html, {
    baseUrl: upstream.url,
    // Relative on purpose: whichever origin served this page keeps serving it,
    // so a click cannot move the frame back onto the app's own origin.
    proxyPrefix: `/api/comparepage/${encodeURIComponent(req.params.key)}?u=`,
    // The reason this route exists at all.
    hideGates: true,
  });

  for (const [key, value] of Object.entries(stripHeaders(upstream.headers))) {
    res.setHeader(key, value);
  }
  res.status(upstream.status);
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  sandboxUnlessFramed(req, res);
  res.send(rewritten);
});

// A proxied document is the reviewed site's markup and scripts with its CSP
// taken off. Served on this app's own hostname it would run as this app, so it
// is sandboxed to an opaque origin unless it is being framed from the proxy
// origin — see mayKeepOrigin() in lib/proxy.js. Set after the upstream headers
// are copied, so nothing of the site's can replace it.
function sandboxUnlessFramed(req, res) {
  if (!mayKeepOrigin({ requestOrigin: originOf(req), fetchDest: req.get('sec-fetch-dest') })) {
    res.setHeader('Content-Security-Policy', PROXIED_SANDBOX);
  }
}

// Shown in the pane when a key has aged out — which it will, because a Compare
// tab left open overnight outlives its key by design. Says the one thing that
// fixes it.
const expiredPreviewPage = () =>
  '<!doctype html><meta charset="utf-8">' +
  '<div style="font:15px/1.5 system-ui,sans-serif;color:#444;padding:40px;max-width:36em">' +
  '<p><strong>This preview link has expired.</strong></p>' +
  '<p>Click Compare again to reload the page.</p></div>';

// Compare view: is the token this server is configured with one Figma accepts?
//
// Asked when the page opens rather than only when a comparison runs. The token
// is otherwise unexamined until a click that fetches a frame, captures a page
// and runs a full QA pass — so a token set with a character missing said nothing
// until the one action it was needed for.
//
// It takes no body. The token is the server's, not the browser's — see
// lib/figma.js — so there is nothing for a caller to send and nothing it could
// send that would be used.
//
// 200 carries the verdict either way, including "no". A non-2xx here means we
// could not reach Figma to ask, which is a different thing entirely and must not
// be reported as a bad token.
// Never throws, and never answers anything but 200. There are three outcomes and
// they are not interchangeable:
//
//   valid: true   Figma accepted the token
//   valid: false  there is no token, or Figma rejected it
//   valid: null   there IS a token and we could not ask about it
//
// The third used to be a 502 carrying only an error string, and the browser
// turned any failed request into "no token is configured" — so a Figma blip, or
// the API restarting under `npm run dev` with the tab already open, told somebody
// their token was missing. The token is written to a file and read back on every
// request, so it was never missing; it just got retyped. `configured` comes from
// figmaTokenSource(), which reads the filesystem and needs no network, so it is
// answerable even when Figma is not.
async function figmaTokenState() {
  const source = figmaTokenSource();
  if (!source.configured) {
    return { valid: false, ...source, reason: source.error || FIGMA_TOKEN_MISSING };
  }
  try {
    return { ...(await verifyFigmaToken(figmaToken())), ...source };
  } catch (err) {
    return { ...source, valid: null, reason: `could not reach Figma to check it — ${err.message}` };
  }
}

app.get('/api/figmatoken', async (req, res) => {
  res.json(await figmaTokenState());
});

// Replace it. A Figma token can be issued with a 30-day expiry, so this is a
// routine act done from a browser rather than a setup step done in a shell —
// which is why it writes a file the next request reads, and needs no restart.
//
// The value is never read back out: the response is the same status the GET
// returns, so a browser learns whether it worked and nothing more.
app.post('/api/figmatoken', async (req, res) => {
  try {
    saveFigmaToken(bodyStr(req, 'figmaToken'));
  } catch (err) {
    res.status(400).json({ error: err.message });
    return;
  }
  // Saved. figmaTokenState() reports whether Figma accepted it, and answers
  // `valid: null` when it could not be asked — saved-but-unverified is its own
  // piece of news, and sending it as a non-2xx made the browser treat a saved
  // token as no token at all.
  res.json(await figmaTokenState());
});

app.delete('/api/figmatoken', async (req, res) => {
  try {
    clearFigmaToken();
  } catch (err) {
    res.status(400).json({ error: err.message });
    return;
  }
  res.json(await figmaTokenState());
});

/* ---------------- ClickUp ---------------- */

// What the panel draws itself from. Like the Figma state above, the token is
// never read back out — only whether there is one, and whether it can be edited
// here or is pinned by the environment.
//
// The list id *is* sent back, because it is a destination rather than a secret
// and the field is useless if it cannot show what is currently set.
const clickupState = () => ({
  tokenConfigured: !!clickupToken(),
  tokenEditable: clickupTokenEditable(),
  listId: clickupListId(),
  listEditable: clickupListEditable(),
});

// Readable by anyone signed in: it carries no secret, and the SEO tab needs to
// know whether the button can work at all.
app.get('/api/clickup', (req, res) => {
  res.json(clickupState());
});

// Both fields save to here, and either may be absent — the panel posts whichever
// one was edited. Saving is attempted for each separately so that a bad list id
// does not discard a good token typed at the same time.
//
// Super admin only, which the Figma token beside it is not. The difference is
// what the credential reaches: a Figma PAT reads designs, while a ClickUp
// personal token can write to every workspace its owner belongs to — the same
// class of secret as the mail server above, where whoever can change it can
// redirect everybody's reset links.
app.post('/api/clickup', requireSuperAdmin, (req, res) => {
  try {
    if (req.body && req.body.clickupToken !== undefined) saveClickupToken(bodyStr(req, 'clickupToken'));
    if (req.body && req.body.clickupListId !== undefined) saveClickupListId(bodyStr(req, 'clickupListId'));
  } catch (err) {
    res.status(400).json({ error: err.message });
    return;
  }
  res.json(clickupState());
});

// The lists the configured token can see, so the destination can be picked
// rather than hunted for. Super admin only, like the fields it fills in — it is
// a read of somebody's whole workspace structure.
app.get('/api/clickup/lists', requireSuperAdmin, async (req, res) => {
  try {
    res.json({ lists: await fetchLists() });
  } catch (err) {
    // 502 rather than 500: the failure is ClickUp's, and the message already
    // says which part of it — the token, the permissions, or the rate limit.
    res.status(502).json({ error: err.message });
  }
});

app.delete('/api/clickup', requireSuperAdmin, (req, res) => {
  try {
    clearClickupToken();
  } catch (err) {
    res.status(400).json({ error: err.message });
    return;
  }
  res.json(clickupState());
});

// Compare view: the Figma frame's own dimensions, read before a comparison runs.
//
// The page has to be captured at the width the design was drawn for, and only
// Figma knows that number. It is asked for separately rather than derived inside
// /api/autocompare because the page pane needs it immediately: deriving it in
// there would leave the pane on a spinner for the whole run, waiting out a
// minute of work for a number that is known in the first second of it.
//
// captureWidth, not frameWidth, is what a caller should render at — this is the
// one place that decides what an over-wide frame means, so the browser and the
// UI cannot disagree about it.
app.post('/api/figmaframe', async (req, res) => {
  const { figmaUrl } = req.body || {};
  const { fileKey, nodeId } = parseFigmaTarget(figmaUrl || '');
  try {
    const token = requireFigmaToken();
    // Together rather than in turn. The device is a second request to Figma, and
    // this route is what both panes wait on before either can render — but it is
    // the smaller of the two by a factor of forty and finishes inside the frame
    // fetch, so asking for it costs the Compare click nothing.
    //
    // Its rejection is swallowed on purpose: it decides what the page pane is
    // drawn inside, and nothing else. A compare must not fail over the shell.
    // The frame half is resolveFrameWidth() in lib/figmacompare.js, which a
    // Design Match run also calls — so the width this route reports and the
    // width a run opens the page at are the same answer, not two.
    const [frame, device] = await Promise.all([
      resolveFrameWidth({ figmaUrl, token }),
      fetchFigmaPrototypeDevice({ fileKey, nodeId, token }).catch(() => null),
    ]);
    res.json({ ...frame, device });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// The automated comparison lived here: /api/autocompare, its polling collector,
// /api/comparereport.xlsx, and the byte-bounded cache that held each run's
// full-page PNGs so the workbook could be built without shipping them through
// the browser.
//
// All of it moved into Automated QA's Design Match mode, which performs the
// comparison during a run (lib/runner.js -> lib/figmacompare.js) and exports it
// as a Word document. A comparison belongs to a run that can be repeated and
// diffed, not to a screen somebody has open.
//
// What stayed is on either side of this line: /api/figmaframe above, because the
// panes and the pins both need the frame's width, and the comment routes below.

/* ---------------- Compare: comments on the page pane ----------------

   Pins dropped on the page beside the design. They are review comments — the
   same rows the Visual feedback panel lists and a share link shows — because
   "the hero sits 40px too low" is the same note whoever leaves it, and a second
   store for it would be a second place to look for feedback on one page.

   The review that holds them is created by the first comment and not before.
   A Compare is two URLs typed into a form and looked at; most are never
   commented on, and minting a review per click would fill the list with pages
   nobody said anything about. So the pane writes nothing until somebody has
   something to say, and from then on the page has a review like any other.

   These routes are the Compare screen's and go off with it — see FEATURES in
   lib/features.js. What they write is visible to whoever holds Visual feedback,
   which is the point of writing it there.

   What they carry is what the pane's composer and thread need, which is the
   same pair of cards the review page draws: labels, the people `@` offers,
   upload limits, replies and attachments. The two screens share the components,
   so anything missing here would be a control that is drawn and does nothing. */

// The width the pane was drawn at, resolved the way the capture itself resolves
// it — /api/screenshot clamps the same way, so this is the width the picture
// being pinned on is really that wide.
const compareWidth = (raw) => {
  const asked = Math.round(Number(raw));
  if (!Number.isFinite(asked)) {
    throw new reviews.InvalidInput('Which width the page was compared at is missing');
  }
  return Math.max(320, Math.min(asked, MAX_VIEWPORT_WIDTH));
};

// Attachments and mentions are looked up per review and handed out per comment.
// A missing map reads as none, which is what it is for a comment nobody
// attached anything to.
const atId = (map, id) => (map instanceof Map ? map.get(id) : map && map[id]) || [];

// A comment as the Compare pane needs it: the public shape, plus the width the
// pin was placed at. That width is not in the guest contract because a review
// shows one device at a time and the device says which; here the capture width
// comes from the Figma frame and is not always one of the four, so it is the
// only thing that says whether a stored pin still describes what is on screen.
const compareComment = (c, files = [], mentions = []) => ({
  ...reviews.publicComment(c, files, mentions),
  width: c.viewport_w || null,
});

// What the pane is told about the review holding its pins.
const compareReview = (req, review) => ({
  id: review.id,
  title: review.title,
  // The share token, so the pane can show what is attached to a comment. Those
  // images are served from the guest route because that is the route that
  // exists, and a second copy of it behind the session cookie would be two
  // places to get the scoping wrong — the same reasoning as the backoffice
  // panel, which is handed the token for the same job.
  token: review.token,
  shareUrl: reviews.shareUrl(originOf(req), review.token),
});

// Everything the composer and the thread need that is not a comment.
//
// Answered for a page with no review yet as well. The first comment is written
// before there is anything to hang these off, and a composer that could not
// mention anybody or pick a label until the *second* comment would be an odd
// thing to explain — so the vocabulary and the roster are the install's until a
// review exists to narrow them.
const compareContext = (req, review) => {
  const active = db.listUsers().filter((u) => u.is_active);
  const state = review ? reviews.effectiveStatus(review) : 'open';
  return {
    // Who `@` offers: everyone already commenting on this page, plus the
    // backoffice accounts, with whoever is asking marked so the picker can
    // leave them out of their own list — see mentionablePeople.
    //
    // Through publicPerson on the way out, exactly as the guest payload is.
    // The list is built with addresses on it because that is what makes two
    // people with one name two people, and none of them is the page's business:
    // it needs a name to write into the text and an id to send back.
    people: reviews
      .mentionablePeople({
        reviewers: review ? db.listReviewAuthors(review.id) : [],
        users: active,
        me: { username: req.user.username, email: req.user.email || null },
      })
      .map(reviews.publicPerson),
    labels: db.listReviewLabels(review ? review.site_id : null),
    assignees: active.map((u) => u.username),
    statuses: reviews.COMMENT_STATUSES,
    upload: uploadLimits(review ? review.id : null),
    // Paused, closed and past-deadline reviews are read-only here exactly as
    // they are on the share link: the same rows, so the same rule. A page
    // nobody has commented on has no review to be any of those.
    canComment: state === 'open',
    reason: reviews.statusReason(state),
  };
};

// The pins already on a page. Answers with an empty list rather than a 404 when
// nobody has commented on it — "no comments yet" is the normal case here, not a
// missing thing.
app.get('/api/comparecomments', (req, res) => {
  let url;
  try {
    url = reviews.validateUrl(String(req.query.url || ''));
  } catch (err) {
    reviewError(res, err);
    return;
  }

  const review = db.reviewByUrl(url);
  if (!review) {
    res.json({ review: null, ...compareContext(req, null), comments: [] });
    return;
  }

  // Only what was left on this page. A review is a site rather than a page —
  // its reviewer browses — and the Compare pane is showing exactly one URL, so
  // a pin from elsewhere on the site would land on a page it was never about.
  // Comments written before pages were recorded have no path and are read as
  // the review's own, which is where they were left.
  const here = reviews.entryPathOf(url);
  const all = db.listReviewComments(review.id);
  // A reply carries no path of its own — it belongs to its parent's page — so
  // it comes back whenever its parent does, and never on its own.
  const kept = new Set(
    all.filter((c) => !c.parent_id && (c.path || here) === here).map((c) => c.id)
  );
  const files = filesByComment(review.id);
  const mentions = db.reviewMentionsByComment(review.id);

  res.json({
    review: compareReview(req, review),
    ...compareContext(req, review),
    comments: all
      .filter((c) => (c.parent_id ? kept.has(c.parent_id) : kept.has(c.id)))
      .map((c) => compareComment(c, atId(files, c.id), atId(mentions, c.id))),
  });
});

app.post('/api/comparecomments', async (req, res) => {
  let url;
  let width;
  try {
    url = reviews.validateUrl(bodyStr(req, 'url'));
    width = compareWidth(req.body && req.body.width);
  } catch (err) {
    reviewError(res, err);
    return;
  }

  let review = db.reviewByUrl(url);
  const created = !review;
  if (review && !reviews.canComment(review)) {
    res.status(409).json({ error: reviews.statusReason(reviews.effectiveStatus(review)) });
    return;
  }

  let comment;
  let uploads;
  try {
    // A reply must belong to *this* page's review. An id from anywhere else is
    // dropped rather than refused — it can only come from a stale pane — and a
    // dropped one leaves a comment of its own, which is visible and fixable.
    let parentId = parseInt(bodyStr(req, 'parentId'), 10);
    if (!Number.isInteger(parentId)) parentId = null;
    else {
      const parent = db.getReviewComment(parentId);
      if (!parent || !review || parent.review_id !== review.id) parentId = null;
    }

    comment = reviews.normaliseComment(
      {
        ...req.body,
        parentId,
        // The page it is about, taken from the URL rather than from the body:
        // the pane only ever shows the one page, and a path arriving separately
        // could only ever disagree with it.
        path: reviews.entryPathOf(url),
        // Whoever is signed in. There is no identity to ask for here — this is
        // the backoffice, not a share link — so the same fallback the other
        // staff-side comment route uses.
        authorName: bodyStr(req, 'authorName') || req.user.username,
        authorEmail: bodyStr(req, 'authorEmail') || req.user.email,
      },
      {
        pageHeight: Number(req.body && req.body.pageHeight) || null,
        // The vocabulary this page's review offers. Empty before there is one,
        // which is also when the composer had no label to offer.
        labels: db.listReviewLabels(review ? review.site_id : null),
      }
    );
    // A pin is how a comment comes back. The pane has no list of its own to
    // read an unpinned note off, so one saved without a spot would be invisible
    // the moment the page was closed. A reply is exempt: it hangs off its
    // parent's pin, which is exactly where it is read.
    if (!comment.parentId && comment.xPct === null) {
      throw new reviews.InvalidInput('Click the page to place the pin first');
    }
    // Decoded and re-encoded *before* anything is written, so a refused image
    // leaves nothing behind — not the comment, and on a first comment not the
    // review either. The reviewer gets the reason, their text is still in the
    // box, and they can send it again without the picture.
    uploads = await attachments.normaliseUploads(req.body && req.body.attachments, {
      usedBytes: review ? db.reviewFileBytes(review.id) : 0,
    });
  } catch (err) {
    reviewError(res, err);
    return;
  }

  if (!review) {
    review = db.createReview({
      ...reviews.validateReview({
        url,
        title: bodyStr(req, 'title'),
        // Opens on the band this was compared at, so the share link shows the
        // layout the comment was left on rather than a desktop one nobody
        // looked at.
        device: reviews.deviceForWidth(width),
      }),
      token: reviews.newReviewToken(),
      createdBy: req.user.id,
    });
  }

  // No capture is taken here on purpose. POST /api/reviews takes one because
  // the link is about to be sent to somebody; this is a pin dropped mid-compare
  // and the save has to be instant. The review page shoots its own page when it
  // is first opened — see publicCapture's `ready` — so nothing is missing by
  // the time anyone looks.
  const saved = db.addReviewComment(review.id, {
    ...comment,
    // A reply has no pin and no width of its own: it is read on its parent's.
    device: comment.parentId ? null : reviews.deviceForWidth(width),
    // The width it was really placed at, not the band's. Compare takes it from
    // the Figma frame, so it is often not one of the four — and rounding it
    // here would leave the pane unable to tell a pin that still fits what is on
    // screen from one placed against a different layout.
    viewportW: comment.parentId ? null : width,
    authorUser: req.user.id,
    ip: req.ip,
    // Their account's address, proved by how they signed in. Same reasoning as
    // the backoffice comment route: marking staff replies unverified would make
    // the most accountable comments look like the doubtful ones.
    verifiedAt: new Date().toISOString(),
  });

  // After the comment, because the comment is the part that cannot be
  // reproduced by trying again — see db.addReviewCommentFiles.
  const files = uploads.length ? db.addReviewCommentFiles(saved.id, uploads) : [];
  // Resolved against what this review actually offers, so an id the page
  // invented or remembered from another page reaches nobody. An id that no
  // longer resolves is dropped rather than refused: losing a mention is better
  // than losing the feedback.
  const mentioned = reviews.resolveMentions(
    req.body && req.body.mentions,
    reviews.mentionablePeople({
      reviewers: db.listReviewAuthors(review.id),
      users: db.listUsers().filter((u) => u.is_active),
    })
  );
  if (mentioned.length) db.addReviewCommentMentions(saved.id, mentioned);

  res.status(201).json({
    review: compareReview(req, review),
    // Whether this is the comment that made the review. The pane says so once —
    // dropping a pin has just put this page in the Visual feedback list, which
    // is worth knowing and invisible otherwise.
    created,
    comment: compareComment(saved, files.map(attachments.publicFile), mentioned),
  });
});

// Resolving, and putting it back. Its own route rather than the /api/reviews
// one it mirrors, because that one belongs to Visual feedback and goes off with
// it — an account holding Compare and not that would find the Resolve button on
// its own thread answering 403.
//
// Scoped by the page, the way the guest routes are scoped by their token: the
// comment has to be on the review for the URL in the body, so a stray id is a
// 404 rather than a write into somebody else's feedback.
app.post('/api/comparecomments/:id/status', (req, res) => {
  let url;
  try {
    url = reviews.validateUrl(bodyStr(req, 'url'));
  } catch (err) {
    reviewError(res, err);
    return;
  }
  const review = db.reviewByUrl(url);
  const comment = db.getReviewComment(idParam(req));
  if (!review || !comment || comment.review_id !== review.id) {
    res.status(404).json({ error: 'Comment not found' });
    return;
  }
  const status = readCommentStatus(req, res);
  if (!status) return;

  const updated = db.setReviewCommentStatus(comment.id, status, req.user.username);
  res.json({ comment: compareComment(updated) });
});

/* ---------------- Backoffice: multi-site dashboard ---------------- */

// Validate + normalise a site payload coming from the dashboard form.
const SCHEDULES = new Set(['off', 'hourly', 'daily', 'weekly']);

// Modes the engine still knows but a site may no longer be set to, each with the
// sentence explaining where its coverage went. A script or CI job still sending
// one of these is not making a typo, so "must be one of" on its own would tell
// it the value is wrong without telling it what to use instead.
const RETIRED_SITE_MODES = {
  single: 'Single-page mode is no longer a site setting — use Manual QA for one page.',
  links:
    'Broken links only is no longer a mode — Full Crawl already checks internal and external links.',
};
function readSiteBody(body, { partial = false } = {}) {
  const out = {};
  const has = (k) => hasField(body, k);

  if (has('url') || !partial) {
    let raw = String((body && body.url) || '').trim();
    if (!raw) throw new Error('URL is required');
    if (!/^https?:\/\//i.test(raw)) raw = 'https://' + raw;
    let parsed;
    try {
      parsed = new URL(raw);
    } catch {
      throw new Error(`"${raw}" is not a valid URL`);
    }
    out.url = parsed.toString();
    // Default the display name to the hostname when none was given.
    if (!partial && !String((body && body.name) || '').trim()) {
      out.name = parsed.hostname.replace(/^www\./, '');
    }
  }
  if (has('name')) {
    const n = String(body.name || '').trim();
    if (n) out.name = n;
  }
  if (has('maxPages') || !partial) {
    out.maxPages = Math.min(Math.max(parseInt((body && body.maxPages) ?? 30, 10) || 30, 1), 100000);
  }
  // Refused rather than clamped like maxPages: a typo of 40 quietly becoming 8
  // is a site hit eight times at once that somebody asked to go easy on.
  if (has('crawlTabs')) {
    const n = Number(body.crawlTabs);
    if (!Number.isInteger(n) || n < 1 || n > CRAWL_TABS_MAX) {
      throw new Error(`Pages at once must be a whole number from 1 to ${CRAWL_TABS_MAX}`);
    }
    out.crawlTabs = n;
  }
  if (has('checkExternal') || !partial) out.checkExternal = !!(body && body.checkExternal);

  // Coverage mode. `singlePage` is still accepted from older callers, and is
  // written alongside `mode` so the two never disagree.
  //
  // Validated against SITE_MODES, not MODES: `single` and `links` are still real
  // engine modes — Manual QA runs on one, and stored runs recorded in
  // the other are replayed through it — but neither is a coverage setting a site
  // can hold. Refused here rather than accepted and then never offered in the
  // UI, which would leave a site on a mode nobody could see or change.
  if (has('mode') || has('singlePage') || !partial) {
    const raw = has('mode') ? String(body.mode) : (body && body.singlePage) ? 'single' : 'full';
    if (!SITE_MODES.includes(raw)) {
      const retired = RETIRED_SITE_MODES[raw];
      throw new Error(
        `${retired ? `${retired} ` : ''}Mode must be one of: ${SITE_MODES.join(', ')}`
      );
    }
    out.mode = raw;
    out.singlePage = false;
  }
  if (has('enabled')) out.enabled = !!body.enabled;

  // Extra check categories. Each is independent and off by default, so an
  // existing site keeps producing the results it always did until asked.
  //
  // `checkMobile` is absent on purpose. The mobile pass is switched off for
  // everyone (`checks.mobile` in lib/tester.js), so a caller still sending it is
  // answered rather than refused — the request succeeds, the flag is not stored,
  // and the row cannot end up claiming a check no run performs. Storing it would
  // undo the migration in lib/db.js the moment an old script ran.
  for (const key of ['checkA11y', 'checkSeo', 'checkSsl']) {
    if (has(key)) out[key] = !!body[key];
  }
  if (has('checkMobile')) out.checkMobile = false;

  // The design a page-mode site is compared against.
  //
  // isFigmaShareLink, not parseFigmaTarget: the parser is an extractor and
  // matches a Figma-looking substring anywhere in the string, which lets
  // `https://notfigma.com/design/abc` through. That is fine where a key is used
  // once and thrown away; this value is stored on the site and shown back as the
  // design it is measured against, so it is held to being a real Figma URL.
  //
  // Empty clears it, which is how a design is detached without deleting a site.
  if (has('figmaUrl')) {
    const raw = String(body.figmaUrl || '').trim();
    if (!raw) {
      out.figmaUrl = null;
    } else if (!isFigmaShareLink(raw)) {
      throw new Error(
        'That does not look like a Figma share link — it should be a figma.com/file, /proto, /design or /board URL.'
      );
    } else {
      out.figmaUrl = raw;
    }
  }

  if (has('notify')) {
    const mode = String(body.notify || 'off');
    if (!NOTIFY_MODES.includes(mode)) {
      throw new Error(`Notify must be one of: ${NOTIFY_MODES.join(', ')}`);
    }
    out.notify = mode;
  }

  if (has('schedule') || !partial) {
    const s = String((body && body.schedule) || 'off');
    if (!SCHEDULES.has(s)) throw new Error(`Unknown schedule "${s}"`);
    out.schedule = s;
  }
  if (has('scheduleHour') || !partial) {
    out.scheduleHour = Math.min(Math.max(parseInt((body && body.scheduleHour) ?? 3, 10) || 0, 0), 23);
  }
  if (has('scheduleDow') || !partial) {
    out.scheduleDow = Math.min(Math.max(parseInt((body && body.scheduleDow) ?? 1, 10) || 0, 0), 6);
  }
  return out;
}

app.get('/api/sites', (req, res) => {
  res.json({ sites: db.listSites(), state: runner.state() });
});

app.post('/api/sites', (req, res) => {
  try {
    res.status(201).json(db.createSite(readSiteBody(req.body)));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.patch('/api/sites/:id', (req, res) => {
  const id = idParam(req);
  if (!orNotFound(res, db.getSite(id), 'Site')) return;
  try {
    const site = db.updateSite(id, readSiteBody(req.body, { partial: true }));
    if (!site.enabled) runner.stopSite(id, 'Stopped — site paused');
    res.json(site);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete(
  '/api/sites/:id',
  deleteRoute((id) => {
    runner.stopSite(id, 'Stopped — site deleted');
    return db.deleteSite(id);
  }, 'Site')
);

// Queue one site. The run itself happens in the background; the dashboard polls
// /api/runs/state for progress.
const BUMPS = new Set(['patch', 'minor', 'major']);
const readBump = (req) => {
  const bump = bodyStr(req, 'bump');
  return BUMPS.has(bump) ? bump : 'patch';
};

app.post('/api/sites/:id/run', (req, res) => {
  const result = runner.enqueueSite(idParam(req), 'manual', {
    userId: req.user.id,
    bump: readBump(req),
  });
  if (!result.ok) {
    res.status(409).json({ error: result.reason });
    return;
  }
  res.json(result);
});

app.post('/api/runs/all', (req, res) => {
  res.json({
    started: runner.runAll('manual', { userId: req.user.id, bump: readBump(req) }),
  });
});

app.get('/api/runs/state', (req, res) => {
  res.json(runner.state());
});

app.get('/api/sites/:id/runs', (req, res) => {
  const id = idParam(req);
  if (!orNotFound(res, db.getSite(id), 'Site')) return;
  res.json({ runs: db.listRuns(id, limitParam(req, 30, 200)) });
});

// Oldest-first series for the trend charts, straight off the summary rows every
// completed run leaves behind. No new data collection — this history was always
// there, it just had nowhere to be seen.
app.get('/api/trends/:id', (req, res) => {
  const id = idParam(req);
  const site = orNotFound(res, db.getSite(id), 'Site');
  if (!site) return;
  res.json({ site: { id: site.id, name: site.name }, runs: db.runTrend(id, limitParam(req, 30, 200)) });
});

/* ---------------- Notifications ----------------
 *
 * Where a run's findings are sent is one setting for the whole install, and the
 * webhook URL is a credential — anyone holding it can post into the channel. So
 * the Alerts panel and these three endpoints are a super admin's. The per-site
 * on/off switch in the sites table is not: that is a fact about the site, and it
 * rides along with the rest of the row on PATCH /api/sites/:id.
 */

app.get('/api/notify/settings', (req, res) => {
  const url = webhookUrl();
  res.json({
    configured: notifyConfigured(),
    // The URL is a secret — anyone holding it can post into the channel — so
    // only enough is echoed back to recognise which one is saved.
    webhookHint: url ? `${url.slice(0, 34)}…` : '',
    fromEnvironment: !db.getSetting(WEBHOOK_KEY) && !!process.env.NOTIFY_WEBHOOK_URL,
    dashboardUrl: dashboardUrl() || '',
    modes: NOTIFY_MODES,
    reviewComments: reviewCommentsNotify(),
  });
});

app.post('/api/notify/settings', (req, res) => {
  if (hasField(req.body, 'webhookUrl')) {
    const raw = bodyStr(req, 'webhookUrl').trim();
    if (raw && !/^https:\/\//i.test(raw)) {
      res.status(400).json({ error: 'The webhook URL must start with https://' });
      return;
    }
    db.setSetting(WEBHOOK_KEY, raw);
  }
  if (hasField(req.body, 'dashboardUrl')) {
    const raw = bodyStr(req, 'dashboardUrl').trim();
    if (raw && !/^https?:\/\//i.test(raw)) {
      res.status(400).json({ error: 'The dashboard URL must start with http:// or https://' });
      return;
    }
    db.setSetting(DASHBOARD_URL_KEY, raw);
  }
  // Sent as a boolean by the panel's Yes/No chips. Read with hasField so that
  // saving the webhook on its own does not silently switch comment alerts off.
  if (hasField(req.body, 'reviewComments')) {
    setReviewCommentsNotify(!!req.body.reviewComments);
  }
  res.json({ configured: notifyConfigured(), reviewComments: reviewCommentsNotify() });
});

// Send a sample alert so the webhook can be proved before a real regression
// depends on it.
app.post('/api/notify/test', async (req, res) => {
  if (!notifyConfigured()) {
    res.status(400).json({ error: 'No webhook is configured yet' });
    return;
  }
  const out = await sendNotification({
    site: { name: 'Site Tester', url: 'https://example.com' },
    run: { version: '0.1', status: 'done', overall: 'ISSUES FOUND', issue_count: 1 },
    diff: { added: [{ type: 'Test notification', url: 'https://example.com/' }], fixed: [], ongoing: [] },
    results: { summary: { overall: 'ISSUES FOUND', pagesChecked: 1 } },
    dashboardUrl: dashboardUrl(),
  });
  if (!out.sent) {
    res.status(502).json({ error: out.error || out.skipped || 'The webhook did not accept the message' });
    return;
  }
  res.json({ ok: true, status: out.status });
});

/* ---------------- Test cases ---------------- */

// Validate a test case. Automated cases need a workable rule; manual ones only
// need a title, since a person supplies the judgement.
const RULE_MODES = new Set(['contains', 'not_contains']);
const RULE_TARGETS = new Set(['all_pages', 'url']);

function readTestCase(body, { partial = false } = {}) {
  const has = (k) => hasField(body, k);
  const out = {};

  if (has('kind') || !partial) {
    const kind = String((body && body.kind) || '');
    if (kind !== 'auto' && kind !== 'manual') throw new Error('Kind must be "auto" or "manual"');
    out.kind = kind;
  }
  if (has('title') || !partial) {
    const title = String((body && body.title) || '').trim();
    if (!title) throw new Error('Title is required');
    if (title.length > 200) throw new Error('Title must be at most 200 characters');
    out.title = title;
  }
  if (has('steps')) out.steps = String(body.steps || '').slice(0, 4000) || null;
  if (has('expected')) out.expected = String(body.expected || '').slice(0, 4000) || null;
  if (has('enabled')) out.enabled = !!body.enabled;

  const kind = out.kind || (body && body.kind);
  if (kind === 'auto') {
    out.ruleType = 'text'; // the only rule type so far
    if (has('ruleTarget') || !partial) {
      const target = String((body && body.ruleTarget) || 'all_pages');
      if (!RULE_TARGETS.has(target)) throw new Error('Target must be "all_pages" or "url"');
      out.ruleTarget = target;
    }
    if (has('ruleMode') || !partial) {
      const mode = String((body && body.ruleMode) || 'contains');
      if (!RULE_MODES.has(mode)) throw new Error('Mode must be "contains" or "not_contains"');
      out.ruleMode = mode;
    }
    if (has('ruleValue') || !partial) {
      const value = String((body && body.ruleValue) || '').trim();
      if (!value) throw new Error('Enter the text to look for');
      if (value.length > 500) throw new Error('Search text must be at most 500 characters');
      out.ruleValue = value;
    }
    if (has('ruleUrl') || !partial) out.ruleUrl = String((body && body.ruleUrl) || '').trim() || null;
    if (has('ruleCaseSensitive')) out.ruleCaseSensitive = !!body.ruleCaseSensitive;

    // A URL-scoped rule is meaningless without the URL.
    const target = out.ruleTarget || (body && body.ruleTarget);
    if (target === 'url' && !partial && !out.ruleUrl) {
      throw new Error('Enter the URL (or path) this test should check');
    }
  }
  return out;
}

app.get('/api/sites/:id/tests', (req, res) => {
  const id = idParam(req);
  if (!orNotFound(res, db.getSite(id), 'Site')) return;
  res.json({ tests: db.listTestCases(id) });
});

app.post('/api/sites/:id/tests', (req, res) => {
  const id = idParam(req);
  if (!orNotFound(res, db.getSite(id), 'Site')) return;
  try {
    res.status(201).json(db.createTestCase(id, readTestCase(req.body)));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.patch('/api/tests/:id', (req, res) => {
  const id = idParam(req);
  const existing = orNotFound(res, db.getTestCase(id), 'Test case');
  if (!existing) return;
  try {
    // Carry the stored kind through so rule validation knows what it's looking at.
    res.json(db.updateTestCase(id, readTestCase({ kind: existing.kind, ...req.body }, { partial: true })));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete('/api/tests/:id', deleteRoute(db.deleteTestCase, 'Test case'));

/* ---------------- Shared test-case library ----------------
 *
 * Test cases are one switchable area rather than two. The four routes above —
 * a site's own cases, reached from the Tests button on its row — belong to
 * `library` in lib/features.js along with everything here, so switching the
 * Test library off (or not granting it) takes the per-site list with it. The
 * templates and the lists they are applied to are the same feature; keeping one
 * without the other leaves half of it.
 *
 * The all-test-cases overview below is its own area (`allTests`), because it is
 * a catalogue of what this tool checks rather than somewhere test cases are
 * edited. It can be on while the library is off, which is why its empty state
 * stops pointing at the Tests button in that case — see AllTestsPanel.
 *
 * The run checklist (/api/runs/:id/checklist) is `library`'s too. Marking a
 * version's manual cases off is test-case work, and those cases only exist
 * because the area does. Not part of either: GET /api/runs/:id/tests, which is
 * a finished run's results — a report must keep reading after the area that
 * produced its tests is switched off, so what was already ticked off stays
 * visible there while the Checklist button itself goes.
 */

// Everything this tool checks, in one place: the built-in suite, the per-page
// crawl checks, and whatever test cases have been added on top.
app.get('/api/test-cases/all', (req, res) => {
  res.json({
    // `fn` is the test itself and can't be serialised — strip it.
    builtin: BUILTIN_TESTS.map(({ name, group, what }) => ({ name, group, what })),
    pageChecks: PAGE_CHECKS,
    custom: db.listAllSiteTestCases(),
    library: db.listLibrary(),
  });
});

app.get('/api/library', (req, res) => {
  res.json({ tests: db.listLibrary() });
});

app.post('/api/library', (req, res) => {
  try {
    res.status(201).json(db.createTestCase(null, readTestCase(req.body)));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Save an existing site test case into the library as a reusable template.
app.post('/api/tests/:id/save-to-library', (req, res) => {
  const copy = orNotFound(res, db.copyTestCase(idParam(req), null), 'Test case');
  if (copy) res.status(201).json(copy);
});

// Copy a library template onto one or more sites.
app.post('/api/library/:id/apply', (req, res) => {
  const id = idParam(req);
  const template = db.getTestCase(id);
  if (!template || template.site_id !== null) {
    res.status(404).json({ error: 'Library test case not found' });
    return;
  }
  const siteIds = Array.isArray(req.body && req.body.siteIds) ? req.body.siteIds : [];
  if (!siteIds.length) {
    res.status(400).json({ error: 'Choose at least one site' });
    return;
  }
  const applied = [];
  const skipped = [];
  for (const raw of siteIds) {
    const siteId = parseInt(raw, 10);
    const site = db.getSite(siteId);
    if (!site) continue;
    // Applying the same template again is almost always a repeated click, not a
    // request for a second identical copy.
    if (db.hasEquivalentTestCase(id, siteId)) {
      skipped.push(site.name);
      continue;
    }
    if (db.copyTestCase(id, siteId)) applied.push(site.name);
  }
  res.json({ applied, skipped });
});

/* ---------------- Manual checklist ---------------- */

const MANUAL_STATUSES = new Set(['pass', 'fail', 'skip']);

app.get('/api/runs/:id/checklist', (req, res) => {
  const run = orNotFound(res, db.getRun(idParam(req)), 'Run');
  if (!run) return;
  res.json({ version: run.version, items: db.manualChecklist(run.id, run.site_id) });
});

app.post('/api/runs/:id/checklist', (req, res) => {
  const run = orNotFound(res, db.getRun(idParam(req)), 'Run');
  if (!run) return;

  const status = bodyStr(req, 'status');
  if (!MANUAL_STATUSES.has(status)) {
    res.status(400).json({ error: 'Status must be pass, fail or skip' });
    return;
  }
  const testCaseId = parseInt((req.body && req.body.testCaseId) ?? NaN, 10);
  const tc = db.getTestCase(testCaseId);
  if (!tc || tc.site_id !== run.site_id) {
    res.status(404).json({ error: 'Test case not found for this site' });
    return;
  }
  db.setManualResult(run.id, testCaseId, {
    status,
    note: bodyStr(req, 'note').slice(0, 2000),
    userId: req.user.id,
  });
  res.json({ ok: true, summary: db.manualSummary(run.id) });
});

// A manual note plus who signed it off, as one line of detail.
const manualDetail = (m) =>
  (m.note || '') + (m.marked_by ? (m.note ? ' · ' : '') + 'marked by ' + m.marked_by : '');

// Every test in a run and how it came out. The automated results live in the
// run's stored payload, which is pruned after the newest few runs per site; the
// manual marks live in their own table and are kept for ever. `checklist` is
// passed in because callers usually need the unmarked entries too.
function runTestList(run, checklist) {
  const results = db.getRunResults(run.id);
  const automated = results
    ? withoutShots(results.functionality).map((f, i) => ({
        name: f.name,
        status: f.status,
        detail: f.detail || '',
        manual: false,
        // What the test did, what it found, and the markup it was looking at.
        // The screenshot is left out and fetched from /shot on demand — a run
        // with a dozen failures would otherwise put a megabyte of base64 into
        // every response that mentions it. `slot` is where the shot lives.
        ...(f.evidence ? { evidence: f.evidence, slot: i } : {}),
      }))
    : [];
  // Only marked items — an unmarked checklist entry is not a result.
  const manual = checklist
    .filter((m) => m.status)
    .map((m) => ({ name: m.title, status: m.status, detail: manualDetail(m), manual: true }));
  return {
    // Distinguishes "this run had no automated tests" from "the detail is gone".
    available: !!results,
    mode: (results && results.mode) || null,
    items: [...automated, ...manual],
    counts: { pass: run.func_pass ?? 0, fail: run.func_fail ?? 0, skip: run.func_skip ?? 0 },
  };
}

app.get('/api/runs/:id/tests', (req, res) => {
  const run = orNotFound(res, db.getRun(idParam(req)), 'Run');
  if (!run) return;

  const checklist = db.manualChecklist(run.id, run.site_id);
  const tests = runTestList(run, checklist);
  const site = db.getSite(run.site_id);
  res.json({
    version: run.version,
    // The run's own mode where it was stored; the site's, which may since have changed, for older runs.
    mode: tests.mode || (site && site.mode) || null,
    resultsAvailable: tests.available,
    automated: tests.items.filter((t) => !t.manual),
    counts: tests.counts,
    manual: checklist.map((m) => ({
      title: m.title,
      status: m.status || 'unmarked',
      note: m.note || '',
      markedBy: m.marked_by || null,
      updatedAt: m.updated_at || null,
    })),
  });
});

// The screenshot a failing functionality test captured, as an image rather than
// base64 inside a JSON body. `slot` is the test's index in the run's stored
// functionality list, which is what /tests and /changes hand out alongside the
// rest of its evidence.
app.get('/api/runs/:id/tests/:slot/shot', (req, res) => {
  const run = orNotFound(res, db.getRun(idParam(req)), 'Run');
  if (!run) return;

  const slot = parseInt(req.params.slot, 10);
  const results = db.getRunResults(run.id);
  const test = results && Number.isInteger(slot) ? (results.functionality || [])[slot] : null;
  const shot = test && test.evidence ? test.evidence.shot : null;
  if (!shot) {
    res.status(404).json({ error: 'No screenshot stored for this test' });
    return;
  }
  // Immutable: a stored run's evidence never changes, and these are re-fetched
  // every time an accordion is opened.
  sendImage(res, decodeDataUrl(shot), 'image/jpeg', STORED_SHOT_CACHE);
});

/* ---------------- Pinpointed issue screenshots ----------------
 *
 * The crawl's stored shot is one JPEG per problem page, shared by every issue on
 * it. This re-opens the page now and rings the specific element, which is what
 * makes an axe violation on a 20px link or one broken image among thirty
 * actionable. Live rather than stored: one shot per issue would be hundreds of
 * JPEGs per run, nearly all never looked at.
 */

// Captures are seconds of real page load each, so the same issue asked for
// twice — reopening an accordion, or two people looking — is served from here.
const SHOT_CACHE_MAX = 40;
const shotCache = new Map(); // cacheKey -> Buffer
// Opening several accordions at once must not launch a dozen page loads.
const SHOT_CONCURRENCY = 3;
let shotsRunning = 0;
const shotQueue = [];

function shotSlot() {
  if (shotsRunning < SHOT_CONCURRENCY) {
    shotsRunning++;
    return Promise.resolve();
  }
  return new Promise((resolve) => shotQueue.push(resolve));
}

function releaseShotSlot() {
  const next = shotQueue.shift();
  if (next) next();
  else shotsRunning--;
}

function cacheShot(key, buffer) {
  shotCache.set(key, buffer);
  // Oldest out first; Map keeps insertion order.
  while (shotCache.size > SHOT_CACHE_MAX) shotCache.delete(shotCache.keys().next().value);
}

app.get('/api/runs/:id/issues/shot', async (req, res) => {
  const run = orNotFound(res, db.getRun(idParam(req)), 'Run');
  if (!run) return;

  const key = String(req.query.key || '');
  if (!key) {
    res.status(400).json({ error: 'Which issue? Pass its key.' });
    return;
  }
  // The key must belong to this run — otherwise this is an open URL-fetcher.
  const issue = db.getRunIssues(run.id).find((i) => i.key === key);
  if (!issue) {
    res.status(404).json({ error: 'No such issue in this run' });
    return;
  }
  const results = db.getRunResults(run.id);
  if (!results) {
    res.status(410).json({ error: "This run's stored detail has been pruned" });
    return;
  }
  const target = issueTarget(issue, results);
  if (!target) {
    res.status(404).json({ error: 'This issue has no page to screenshot' });
    return;
  }

  const cacheKey = `${run.id}|${key}`;
  const cached = shotCache.get(cacheKey);
  if (cached) {
    sendImage(res, cached, 'image/jpeg', LIVE_SHOT_CACHE);
    return;
  }

  await shotSlot();
  try {
    const { buffer, found } = await captureIssueShot(target);
    cacheShot(cacheKey, buffer);
    // Whether the element was actually located and shown. A header rather than
    // the body, since the body has to stay a valid image. Visible in devtools
    // when a shot looks like it has nothing marked on it.
    res.setHeader(
      'X-Issue-Element',
      found
        ? `${found.tag} ${found.w}x${found.h}` +
          (found.hidden ? ' hidden-panel' : '') +
          (found.offscreen ? ' off-canvas-not-shown' : '')
        : 'not-found'
    );
    sendImage(res, buffer, 'image/jpeg', LIVE_SHOT_CACHE);
  } catch (err) {
    res.status(502).json({ error: `Could not capture the page: ${err.message}` });
  } finally {
    releaseShotSlot();
  }
});

// The page screenshot the crawl captured for a page that had a problem. `slot`
// is the page's index in the run's stored page list, handed out alongside the
// issue's evidence by /changes.
app.get('/api/runs/:id/pages/:slot/shot', (req, res) => {
  const run = orNotFound(res, db.getRun(idParam(req)), 'Run');
  if (!run) return;

  const slot = parseInt(req.params.slot, 10);
  const results = db.getRunResults(run.id);
  const page = results && Number.isInteger(slot) ? (results.pages || [])[slot] : null;
  if (!page || !page.screenshot) {
    res.status(404).json({ error: 'No screenshot stored for this page' });
    return;
  }
  sendImage(res, decodeDataUrl(page.screenshot), 'image/jpeg', STORED_SHOT_CACHE);
});

// The same page as the mobile pass saw it — a 390px-wide capture, taken in the
// phone context, and the only honest evidence for a mobile finding. A separate
// endpoint rather than a flag on the one above because `slot` indexes a
// different list: the mobile pass visits a handful of pages, not the whole
// crawl. See lib/evidence.js, which decides which of the two an issue gets.
app.get('/api/runs/:id/mobile/:slot/shot', (req, res) => {
  const run = orNotFound(res, db.getRun(idParam(req)), 'Run');
  if (!run) return;

  const slot = parseInt(req.params.slot, 10);
  const results = db.getRunResults(run.id);
  const seen = results && Number.isInteger(slot) ? (results.mobile || [])[slot] : null;
  if (!seen || !seen.screenshot) {
    res.status(404).json({ error: 'No phone-width screenshot stored for this page' });
    return;
  }
  sendImage(res, decodeDataUrl(seen.screenshot), 'image/jpeg', STORED_SHOT_CACHE);
});

// Attach the accordion evidence to every issue that can have one. Page-level
// findings have no test behind them, so theirs is rebuilt from what the crawl
// stored — see lib/evidence.js. Functionality failures are matched back to the
// test that produced them, which recorded its own trace as it ran.
function withEvidence(issues, results, linkSources, funcByKey) {
  if (!results) return issues;
  // Rebuilt from the stored comparison rather than read from it, so runs stored before issues knew their section still get a picture.
  const designByKey = new Map(designIssueList(results.visual).map((d) => [d.key, d]));
  return issues.map((i) => {
    const fromTest = funcByKey.get(i.key);
    if (fromTest) return { ...i, evidence: fromTest.evidence, slot: fromTest.slot, shotKind: 'tests' };
    const fromDesign = designByKey.get(i.key);
    if (fromDesign) {
      return fromDesign.hasShot ? { ...i, evidence: { hasShot: true }, slot: fromDesign.section, shotKind: 'design' } : i;
    }
    const built = issueEvidence(i, results, linkSources);
    if (!built) return i;
    // `pinpoint` marks the issues whose evidence names an actual element — an
    // axe target, a broken <img>, a tap target too small to hit, the widest
    // element on a phone. Those get the live ringed capture instead of the
    // shared page shot, because "which element?" is the question the page shot
    // cannot answer. The rest keep the run-time screenshot, which is the honest
    // thing to show when there is no one element to point at.
    const target = issueTarget(i, results);
    const canPinpoint = !!(target && (target.selector || target.imageSrc));
    const evidence = canPinpoint ? { ...built.evidence, pinpoint: true } : built.evidence;
    // Which stored shot backs it when there is no pinpoint: lib/evidence.js
    // sends a mobile finding to the phone-width capture and everything else to
    // the crawl's page shot.
    return { ...i, evidence, slot: built.slot, shotKind: built.shotKind || 'pages' };
  });
}

// The completed run immediately before this one is the version a run is
// compared against — the same baseline the runner used when the numbers were
// recorded. Shared by /changes and /seo so the two can never disagree about
// what "since the previous version" means.
function previousRun(run) {
  return (
    db
      .listRuns(run.site_id, 200)
      .find(
        (r) =>
          r.status === 'done' &&
          (r.started_at < run.started_at || (r.started_at === run.started_at && r.id < run.id))
      ) || null
  );
}

/**
 * The previous version's SEO findings, for marking this version's as new or
 * fixed — but only when that version actually looked for them.
 *
 * A run with SEO switched off recorded none, and an empty list is
 * indistinguishable from a clean one. Compared against it, every finding on this
 * version reads as newly appeared and the tab reports a regression nobody
 * caused. The same trap diffIssues() guards against, on the tab that shows it in
 * the most detail.
 *
 * With no comparable baseline the honest answer is that nothing can be claimed
 * either way, and handing back the current list is how that is said to
 * groupSeoIssues(): every page matches one in `previous`, so none is marked new,
 * and nothing is missing from it, so none is marked fixed.
 *
 * No previous run at all is a different thing and keeps the empty list — on a
 * first version everything found genuinely is new.
 */
function comparableSeoBaseline(previous, current, isSeo, checkFlag = 'seo') {
  if (!previous) return [];
  // `checkFlag` is the `checks` entry that says whether the previous run looked
  // at this family at all — `seo` for the site audit, `a11y` and `pageAudit`
  // for the grouped Accessibility and JS errors tabs (see GROUPS). Null means
  // the family is examined on every run, which failed pages are: a page that
  // does not load is recorded in every mode.
  const checks = db.getRunChecks(previous.id);
  if (checkFlag && checks && checks[checkFlag] === false) return current;
  return db.getRunIssues(previous.id).filter(isSeo);
}

// What changed between a run and the version before it: which issues this
// version fixed, which it introduced, and which are still outstanding.
app.get('/api/runs/:id/changes', (req, res) => {
  const id = idParam(req);
  const run = orNotFound(res, db.getRun(id), 'Run');
  if (!run) return;

  const previous = previousRun(run);

  // Every test and how it came out, so the panel can offer passed/failed/skipped
  // tabs beside the issue tabs. Marked manual results are folded in; unmarked
  // ones belong on the checklist, not in a results tally.
  const tests = runTestList(run, db.manualChecklist(run.id, run.site_id));

  // Outstanding issues get their evidence; `fixed` ones deliberately do not.
  // A fixed issue came from the *previous* version's payload, so this run holds
  // nothing to show for it — and there is nothing left to go and look at.
  const results = db.getRunResults(run.id);
  const linkSources = results ? buildLinkSources(results.pages) : new Map();
  const funcByKey = new Map(
    tests.items.filter((t) => !t.manual && t.evidence).map((t) => ['func|' + t.name, t])
  );
  const attach = (issues) => withEvidence(issues, results, linkSources, funcByKey);

  const current = db.getRunIssues(id);
  if (!previous) {
    res.json({
      version: run.version,
      previousVersion: null,
      added: attach(current),
      fixed: [],
      ongoing: [],
      tests,
      note: 'First recorded version — everything found is listed as new.',
    });
    return;
  }

  const diff = diffIssues(db.getRunIssues(previous.id), current, {
    prevChecks: db.getRunChecks(previous.id),
    currChecks: db.getRunChecks(id),
  });
  res.json({
    version: run.version,
    previousVersion: previous.version,
    added: attach(diff.added),
    fixed: diff.fixed,
    ongoing: attach(diff.ongoing),
    tests,
  });
});

// A crawled page is identified by its URL, and the two sides of a comparison
// don't always spell it the same way — an issue's `url` is what the crawl
// recorded, a link found on another page may or may not carry the trailing
// slash. Compared on a normalised form so /about and /about/ are one page.
/* ---------------- Crawler identity, for the SEO tab's footer ----------------
 *
 * The version is this package's own, read once at boot — the "engine" is this
 * app, and inventing a separate build number for it would be a string nobody
 * could trace to anything.
 *
 * The address is resolved when asked, NOT recorded at crawl time, and the tab
 * says "resolves to" in the present tense because of it. Runs already in the
 * database were crawled before anything captured an address, so the honest
 * choice is to report what the hostname points at now and label it as now,
 * rather than print today's answer under a past-tense heading.
 *
 * Cached for an hour so a tab that is opened repeatedly does not issue a DNS
 * query per render, and failures are cached too: a host that does not resolve
 * should not cost a lookup every time somebody clicks the tab.
 */
const ENGINE_VERSION = (() => {
  try {
    return JSON.parse(readFileSync(path.join(__dirname, 'package.json'), 'utf8')).version || null;
  } catch {
    return null;
  }
})();

const HOST_TTL_MS = 60 * 60 * 1000;
const hostCache = new Map();

async function resolveHost(siteUrl) {
  let host;
  try {
    host = new URL(String(siteUrl)).hostname;
  } catch {
    return null;
  }
  const hit = hostCache.get(host);
  if (hit && Date.now() - hit.at < HOST_TTL_MS) return hit.value;
  let value = null;
  try {
    const { address, family } = await dnsLookup(host);
    value = { host, address, family };
  } catch {
    // Unresolvable is an answer: cached so the next render does not retry, and
    // reported as null so the tab omits the line rather than showing a blank.
    value = null;
  }
  hostCache.set(host, { at: Date.now(), value });
  return value;
}

// What a page row needs beside its issue — whether the page itself loaded, and
// how much else is wrong with it — is pageFactsIndex in lib/crawlgraph.js, built
// once per request. It was a per-issue scan here, and on a large site audit that
// was a minute of CPU with the whole API stopped behind it.

/**
 * What the site-audit tab groups.
 *
 * Not only SEO: broken images and dead outbound links were the last categories
 * still drawn as one raw row per page, and they are the same kind of finding —
 * a fault with a severity, a fix and somebody who has to be told about it. They
 * were folded into the same catalogue (lib/seorules.js) rather than given a
 * second grouping engine, and their own tabs were removed, so one fault appears
 * in one place.
 *
 * The issue *keys* are untouched by this. Rewriting them would make every
 * broken image already in the database read as fixed, and be raised again as
 * new, on the first run after the change.
 */
const AUDIT_TYPES = ['SEO', 'Broken image', 'Broken external link'];
const isAuditIssue = (i) => AUDIT_TYPES.includes(i.type);

// The site-audit tab's own view of a run: the same issues /changes hands out,
// but grouped by the check that raised them rather than listed one per page.
//
// A site that fails one rule on ninety pages produces ninety near-identical
// lines in the flat list, which reads as ninety problems when it is one template
// to fix. Grouping here rather than in the browser keeps the rule catalogue
// (severity, category, fix text) on the server, where the report generators can
// reach it too.
/**
 * The grouped tabs. Each is the site audit's table — one row per check, with a
 * severity, the pages it affects, the change since the last version, a trend and
 * what to do — fed a different family of findings.
 *
 * `types` is which issues a tab takes, `catalogue` how those issues name their
 * checks and what each check is called (lib/rulegroups/), and `checkFlag` the
 * run's `checks` entry that says whether the previous version looked at this
 * family at all, so a category switched on today does not read as a flood of
 * regressions.
 *
 * AUDIT_TYPES is deliberately not widened to take these in. They are separate
 * tabs, and AUDIT_TYPES also decides the Crawled Pages "have issues" filter and
 * the per-page drill-down's grouping, both of which would change underneath.
 */
const GROUPS = {
  seo: { types: AUDIT_TYPES, catalogue: SEO_CATALOGUE, checkFlag: 'seo' },
  failed: { types: ['Page failed to load'], catalogue: LOAD_CATALOGUE, checkFlag: null },
  js: { types: ['JavaScript error'], catalogue: JS_CATALOGUE, checkFlag: 'pageAudit' },
  a11y: { types: ['Accessibility'], catalogue: A11Y_CATALOGUE, checkFlag: 'a11y' },
};

/**
 * How many pages the accessibility pass actually looked at in a run.
 *
 * axe runs on the first A11Y_PAGE_BUDGET pages only, so on a 1,000-page crawl a
 * rule failing on every page it checked reads as 1% of the crawl. The tab's
 * share column and headline are measured against this instead. Counted from the
 * payload while it exists; once it has been pruned, the budget is the most it
 * could have been.
 */
function a11yPagesAudited(run, results) {
  if (results && Array.isArray(results.pages)) {
    return results.pages.filter((p) => p && p.a11y != null).length;
  }
  return Math.min(A11Y_PAGE_BUDGET, run.pages_checked ?? A11Y_PAGE_BUDGET);
}

/**
 * One grouped tab's view of a run: the issues of its family, grouped by check,
 * with everything the table around them needs. Shared by the tab and by the
 * ClickUp send, so a ticket says exactly what the row it came from says.
 *
 * `withHistory` is off for the send, which has no use for the trend.
 */
function groupedAudit(run, key, { withHistory = true } = {}) {
  const group = GROUPS[key];
  const inGroup = (i) => group.types.includes(i.type);
  const previous = previousRun(run);

  // Evidence is attached the same way /changes does it, so a page opened from
  // the grouped view shows the identical trace. `results` is null once the run's
  // payload has been pruned, and withEvidence then hands the issues back
  // untouched — the grouping still works, the pages just carry no evidence.
  const results = db.getRunResults(run.id);
  const all = db.getRunIssues(run.id);
  let current = withEvidence(
    all.filter(inGroup),
    results,
    results ? buildLinkSources(results.pages) : new Map(),
    new Map()
  );
  const factsFor = pageFactsIndex(results, all);
  current = current.map((i) => ({ ...i, ...factsFor(i.url) }));
  // A navigation error's detail is Playwright's call log, colour codes and all.
  // Cleaned for display only — the grouping reads the stored detail, which is
  // what the catalogue's patterns are written against.
  if (key === 'failed') current = current.map((i) => ({ ...i, detail: cleanLoadDetail(i.detail) }));

  const baseline = comparableSeoBaseline(previous, current, inGroup, group.checkFlag);
  let history = [];
  if (withHistory) {
    // Trend runs to the version being viewed and no further: opening v0.2 must
    // not show a line that carries on into v0.3. Runs are oldest first, so
    // everything after this one is dropped.
    const all = db.issueHistory(run.site_id, group.types, SEO_TREND_RUNS);
    const at = all.findIndex((h) => h.runId === run.id);
    history = at >= 0 ? all.slice(0, at + 1) : all;
  }
  return {
    previous,
    results,
    grouped: groupSeoIssues({ current, previous: baseline, history, catalogue: group.catalogue }),
  };
}

// A grouped tab's own view of a run: the same issues /changes hands out, but
// grouped by the check that raised them rather than listed one per page.
//
// A site that fails one rule on ninety pages produces ninety near-identical
// lines in the flat list, which reads as ninety problems when it is one template
// to fix. Grouping here rather than in the browser keeps the catalogues
// (severity, category, fix text) on the server, where the ClickUp send can
// rebuild the same row, and where the trend's history lives.
// A Full Crawl or SEO Testing run from the stretch when those crawled the whole site, up to this many pages.
const OLD_WHOLE_SITE_CAP = 50000;
const wholeSiteRun = (results) =>
  (results.mode === 'full' || results.mode === 'seo') && results.crawlLimit === OLD_WHOLE_SITE_CAP;

async function sendGroupedAudit(req, res, key) {
  const id = idParam(req);
  const run = orNotFound(res, db.getRun(id), 'Run');
  if (!run) return;
  if (!Object.prototype.hasOwnProperty.call(GROUPS, key)) {
    res.status(404).json({ error: 'No such grouped tab' });
    return;
  }

  const { previous, results, grouped } = groupedAudit(run, key);

  // The SEO tab heads itself with what was crawled, the way Semrush's does, so
  // these ride along rather than costing the tab a second request. Site and run
  // facts only — deliberately no device or JS-rendering flag: neither is
  // recorded per run, and reporting today's site setting as though it described
  // this crawl would be a claim the data cannot support.
  const site = db.getSite(run.site_id);

  // The accessibility pass sees a fraction of the crawl. Its share column is
  // measured against the pages it checked, and the tab says how many that was,
  // so "20 links on 10 pages" cannot be read as 10 pages out of a thousand.
  const audited = key === 'a11y' ? a11yPagesAudited(run, results) : null;
  const crawled = run.pages_checked ?? null;
  // The "/ N" beside the page count, read from what this run recorded rather
  // than from today's site row, so a Max pages changed since does not rewrite an
  // old run. A run from before the limit was recorded falls back to the site's
  // Max pages, which is what it ran on.
  //
  // Full Crawl and SEO Testing ran whole-site for a while (see crawlPageLimit in
  // lib/tester.js), recording the 50,000-page safety limit as theirs. Such a run
  // has no N worth showing unless that limit is what ended it — "45 / 50000"
  // would read as a crawl that fell short.
  let crawlLimit = site ? site.max_pages : null;
  if (results && results.crawlLimit != null) {
    crawlLimit = wholeSiteRun(results) && !results.crawlCapped ? null : results.crawlLimit;
  }
  const notes = [];
  if (audited != null && crawled != null && audited < crawled) {
    notes.push(`Accessibility was checked on the first ${audited} of ${crawled} crawled pages, so these counts describe those ${audited} — not the whole site.`);
  }
  if (results && results.crawlCapped && wholeSiteRun(results)) {
    notes.push(`The crawl stopped at its ${results.crawlLimit}-page safety limit, so pages beyond it were not checked. A site that reaches it usually has endless filter, sort or calendar links.`);
  }
  const note = notes.length ? notes.join(' ') : null;

  res.json({
    group: key,
    version: run.version,
    previousVersion: previous ? previous.version : null,
    pagesCrawled: audited ?? crawled,
    ...(audited != null ? { pagesScope: 'checked' } : {}),
    ...(note ? { note } : {}),
    resultsAvailable: !!results,
    siteUrl: site ? site.url : null,
    siteName: site ? site.name : null,
    maxPages: crawlLimit,
    finishedAt: run.finished_at || run.started_at || null,
    // Both ends, so the tab can say how long the crawl took. Sent as the two
    // timestamps rather than a duration because a run that never finished has
    // no duration — and a computed 0 would read as "instant" rather than "still
    // going, or died".
    startedAt: run.started_at || null,
    engineVersion: ENGINE_VERSION,
    // Present tense on purpose — see resolveHost. Null when the name does not
    // resolve, and the tab omits the line rather than printing an empty value.
    host: site ? await resolveHost(site.url) : null,
    // What the Send to ClickUp button on each row needs to know, gathered here
    // rather than asked for per row — the rows come from this one response and a
    // request each would be dozens for one screen.
    //
    // `sent` is keyed by rule id and covers the whole site, not this run: a check
    // filed from v0.3 is still filed when you open v0.9, and a button offering to
    // file it again would make a duplicate.
    //
    // Only the site audit sends to ClickUp for now. The other tabs report it as
    // not configured, which hides the button rather than offering one the send
    // route would refuse.
    clickup:
      key === 'seo'
        ? {
            configured: !!clickupToken() && !!listIdForSite(site),
            sent: site ? db.clickupTasksForSite(site.id) : {},
          }
        : { configured: false, sent: {} },
    ...grouped,
  });
}

app.get('/api/runs/:id/seo', (req, res) => sendGroupedAudit(req, res, 'seo'));
app.get('/api/runs/:id/grouped/:group', (req, res) =>
  sendGroupedAudit(req, res, String(req.params.group || ''))
);

/**
 * File one failing SEO check as a ClickUp task.
 *
 * A POST from the button on the row. Deliberately one rule at a time and never
 * in bulk: the rate limit is 100 requests a minute, and more to the point a
 * "send all" would put the entire audit in somebody's tracker in one click,
 * which is the thing this integration exists not to do.
 *
 * Idempotent by the mapping table rather than by asking ClickUp: a second click
 * answers 200 with the task that already exists, so a double-click, a retry, or
 * two people looking at the same screen cannot produce two tickets.
 */
app.post('/api/runs/:id/seo/:ruleId/clickup', async (req, res) => {
  const id = idParam(req);
  const run = orNotFound(res, db.getRun(id), 'Run');
  if (!run) return;

  const ruleId = String(req.params.ruleId || '');
  const site = db.getSite(run.site_id);
  if (!site) {
    res.status(404).json({ error: 'That run has no site' });
    return;
  }

  // Already filed. Answered before anything is built, so the common case of a
  // stale tab clicking twice costs no work and, more importantly, no ticket.
  const existing = db.clickupTaskFor(site.id, ruleId);
  if (existing) {
    res.json({ ...existing, alreadySent: true });
    return;
  }

  const listId = listIdForSite(site);
  if (!listId) {
    res.status(400).json({ error: CLICKUP_LIST_MISSING });
    return;
  }

  // The rule is rebuilt from the same grouping the tab renders, so the task says
  // exactly what the row it was sent from says. Recomputed rather than taken
  // from the request: a client that could name the wording could file anything
  // it liked into the workspace.
  const {
    grouped: { rules },
  } = groupedAudit(run, 'seo', { withHistory: false });

  const rule = rules.find((r) => r.id === ruleId);
  if (!rule) {
    res.status(404).json({ error: 'That check is not failing on this run, so there is nothing to file.' });
    return;
  }

  try {
    const sheetName = sheetFilename({ rule, site });

    // The spreadsheet is built *before* the task, not after, so that the
    // description can be decided on whether there is one.
    //
    // The pages live in the sheet now rather than in the body. If the sheet
    // cannot be produced, taskForRule is given no filename and falls back to
    // listing them inline — because the alternative is a ticket that names 50
    // affected pages and identifies none of them.
    let buffer = null;
    let sheetError = null;
    try {
      buffer = await buildIssueSheet({ rule, site, run });
    } catch (err) {
      sheetError = `The spreadsheet could not be built (${err.message}), so the pages are listed in the description instead.`;
    }

    const created = await createTask({
      listId,
      task: taskForRule({ rule, site, run, sheetName: buffer ? sheetName : null }),
    });

    // Uploading is a second call and deliberately cannot fail the send: the task
    // exists by this point, and throwing would leave a created task this app has
    // no record of — so the button would offer to file it again and make a
    // duplicate, the one outcome the mapping table exists to prevent.
    if (buffer) {
      try {
        await attachFile({ taskId: created.id, filename: sheetName, buffer });
      } catch (err) {
        sheetError = err.message;
      }
    }
    // Recorded only now that ClickUp has confirmed it. A row written before the
    // call would leave a failed send looking filed, and the check could never be
    // sent again.
    const saved = db.saveClickupTask({
      siteId: site.id,
      ruleId,
      taskId: created.id,
      taskUrl: created.url,
      runId: run.id,
      userId: req.user ? req.user.id : null,
    });
    // `sheetError` rides along rather than being swallowed: the send succeeded,
    // so this is not a failure, but "the attachment is missing and here is why"
    // is news the person who clicked should get instead of discovering it in
    // ClickUp.
    res.json({ ...saved, alreadySent: false, sheetError });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

/**
 * Forget a filing, so the check can be sent again.
 *
 * Built for a task deleted in ClickUp, where the stored link 404s and the row
 * would otherwise point at it forever. It turned out to be reachable by
 * accident on a task that was alive — one stray click, and the next Send made a
 * duplicate ticket.
 *
 * So ClickUp is asked first. A task that is gone is forgotten without ceremony,
 * which is the case this exists for. A task that is still there answers 409 and
 * says so, and only a deliberate `?force=1` will forget it.
 *
 * 409 rather than 403: the request is not forbidden, it conflicts with a state
 * the caller did not know about, and re-sending with force is the resolution.
 */
app.delete('/api/runs/:id/seo/:ruleId/clickup', async (req, res) => {
  const id = idParam(req);
  const run = orNotFound(res, db.getRun(id), 'Run');
  if (!run) return;

  const ruleId = String(req.params.ruleId || '');
  const existing = db.clickupTaskFor(run.site_id, ruleId);
  // Nothing recorded. Answering ok rather than 404 keeps the button idempotent —
  // two tabs undoing the same row should not produce an error in one of them.
  if (!existing) {
    res.json({ ok: true, forgotten: false });
    return;
  }

  if (req.query.force !== '1' && clickupToken()) {
    const alive = await taskExists({ taskId: existing.id });
    if (alive) {
      res.status(409).json({
        error:
          'That ClickUp task still exists. Forgetting it here will not delete it, and sending again would create a second copy.',
        taskUrl: existing.url,
        // What the browser should offer, said by the server so the wording
        // lives with the rule rather than being reinvented in the component.
        confirm: 'Forget it anyway?',
      });
      return;
    }
    // `null` is "could not tell" — ClickUp unreachable, or the token gone. The
    // undo is allowed through: refusing would strand a row nobody can clear,
    // which is the fault this endpoint exists to fix.
  }

  db.forgetClickupTask(run.site_id, ruleId);
  res.json({ ok: true, forgotten: true });
});

// Every page the crawl actually visited — the roll call the rest of this app
// does not have.
//
// The issue-shaped views all answer "what is wrong?", so a page with nothing
// wrong appears in none of them. On the run this was built against that is 3
// pages of 30: crawled, checked, clean, and invisible. "Did it even look at
// this page?" was therefore unanswerable, which is the question this route
// exists for — and it is why clean pages are included rather than filtered out.
//
// Reads the stored crawl payload, so it is subject to pruning in a way the
// issue list is not: `getRunIssues` survives, `getRunResults` does not. Past
// the retention window this answers an empty list with `resultsAvailable:
// false`, and the client says so rather than drawing an empty table that reads
// as "nothing was crawled".
app.get('/api/runs/:id/pages', (req, res) => {
  const id = idParam(req);
  const run = orNotFound(res, db.getRun(id), 'Run');
  if (!run) return;

  const results = db.getRunResults(run.id);
  const pages = results ? results.pages || [] : [];
  const all = db.getRunIssues(id);

  // Everything below is keyed on pageKey() and looked up, never scanned. The
  // obvious spellings — `pages.find(q => samePage(q.url, link))` per link, and
  // `all.filter(i => samePage(i.url, p.url))` per page — are both O(n²) against
  // a crawl that is allowed to reach 20,000 pages, and this route reads the
  // whole crawl rather than one page of it.
  const byKey = new Map(pages.map((p) => [pageKey(p.url), p.url]));

  // Two tallies, because this route feeds two readers. The site-audit tab wants
  // the count of what *it* lists, so its Clean column cannot disagree with its
  // own check rows, and anything looking at the crawl as a whole wants the
  // total — a slow page or a JS error is in the second and not the first.
  //
  // This counted SEO alone until broken images joined the audit. A page whose
  // only fault was a broken image then read as clean here while the tab above
  // listed it under a failing check, which is the Clean number disagreeing with
  // the table beside it.
  const issueCounts = new Map();
  const auditCounts = new Map();
  for (const i of all) {
    if (!i.url) continue;
    const key = pageKey(i.url);
    issueCounts.set(key, (issueCounts.get(key) || 0) + 1);
    if (isAuditIssue(i)) auditCounts.set(key, (auditCounts.get(key) || 0) + 1);
  }

  // How far each page sits from the entry page, over the links this crawl
  // recorded. Derived rather than stored, so it is available on runs that were
  // crawled long before this column existed — see lib/crawlgraph.js for what
  // that derivation can and cannot see.
  const depths = crawlDepths(pages, results ? results.startUrl : null);

  // Counted over pages rather than over links, so a nav repeating the same href
  // three times counts once — which is what "links to it" means.
  const incoming = new Map();
  for (const p of pages) {
    const from = pageKey(p.url);
    const seen = new Set();
    for (const link of p.internalLinks || []) {
      const key = pageKey(link);
      // Only links to pages that were themselves crawled: an incoming count
      // that included uncrawled URLs would not agree with this table's rows.
      if (!byKey.has(key) || key === from || seen.has(key)) continue;
      seen.add(key);
      incoming.set(key, (incoming.get(key) || 0) + 1);
    }
  }

  res.json({
    version: run.version,
    resultsAvailable: !!results,
    pagesCrawled: run.pages_checked ?? null,
    pages: pages.map((p) => ({
      url: p.url,
      title: p.title || '',
      status: p.status ?? null,
      ok: !!p.ok,
      error: p.error || null,
      loadMs: p.loadMs ?? null,
      issueCount: issueCounts.get(pageKey(p.url)) ?? 0,
      auditIssueCount: auditCounts.get(pageKey(p.url)) ?? 0,
      incomingInternalLinks: incoming.get(pageKey(p.url)) ?? 0,
      outgoingInternalLinks: (p.internalLinks || []).length,
      // Clicks from the entry page. `null` where the crawl's own link graph
      // does not reach the page — which is not depth 0, and must not render as
      // a number.
      depth: depths.get(pageKey(p.url)) ?? null,
      images: p.imageCount ?? null,
      // Present only when the browser reported them, which is not every page.
      lcp: p.vitals ? (p.vitals.lcp ?? null) : null,
      // What the SEO tab's Statistics view counts. Lengths rather than the text
      // itself: the strings are already on /page for one URL at a time, and
      // thirty full titles and descriptions would several times the size of this
      // response for a view that only ever measures them.
      //
      // `null` means the page was not SEO-audited at all (the crawl audits a
      // subset), which is not the same as a page whose title is missing — that
      // is 0. Statistics has to be able to tell those apart or "12 pages have no
      // description" quietly includes pages nobody looked at.
      meta: p.seoMeta
        ? {
            titleLength: (p.seoMeta.title || '').trim().length,
            descriptionLength: (p.seoMeta.description || '').trim().length,
            h1Count: p.seoMeta.h1Count ?? null,
            hasCanonical: !!p.seoMeta.canonical,
            openGraph: !!(p.seoMeta.markup && p.seoMeta.markup.openGraph),
            twitterCard: !!(p.seoMeta.markup && p.seoMeta.markup.twitterCard),
            jsonLd: p.seoMeta.markup ? (p.seoMeta.markup.jsonLd ?? 0) : 0,
          }
        : null,
    })),
  });
});

// Everything known about one crawled page: what it is, what links to it, and
// every issue found on it — the bottom of the SEO tab's drill-down.
//
// Deliberately not restricted to SEO. Somebody who has clicked through a check
// and then a page is asking "what is wrong with *this page*", and answering
// that with only the category they happened to arrive through would hide the
// broken image sitting next to the missing meta description.
//
// Identified by `?url=` rather than by the page's index in the stored crawl:
// slots shift between runs, and the drill-down arrives holding a URL.
app.get('/api/runs/:id/page', (req, res) => {
  const id = idParam(req);
  const run = orNotFound(res, db.getRun(id), 'Run');
  if (!run) return;

  const url = String(req.query.url || '');
  if (!url) {
    res.status(400).json({ error: 'A url is required' });
    return;
  }

  const results = db.getRunResults(run.id);
  const page = results ? (results.pages || []).find((p) => samePage(p.url, url)) : null;

  // Issues come from the issue table rather than from the page record, so a run
  // whose payload has been pruned still lists what was wrong — it just cannot
  // show the evidence or the summary behind it.
  const all = db.getRunIssues(id);
  const mine = all.filter((i) => i.url && samePage(i.url, url));
  if (!page && !mine.length) {
    res.status(404).json({ error: 'That page is not in this run' });
    return;
  }

  const previous = previousRun(run);
  const previousKeys = new Set((previous ? db.getRunIssues(previous.id) : []).map((i) => i.key));
  const previousChecks = previous ? db.getRunChecks(previous.id) : null;
  // "new" means this finding was not on the previous version — which only holds
  // if that version looked for its category. One that did not recorded nothing,
  // so marking everything here new would report a regression nobody caused. On a
  // first version there is no such doubt and everything found really is new.
  const stateOf = (issue) => {
    if (previousKeys.has(issue.key)) return 'open';
    if (!previous || !previousChecks) return 'new';
    const category = issueCategory(issue.key);
    return category && previousChecks[category] === false ? 'open' : 'new';
  };
  const withEv = withEvidence(
    mine,
    results,
    results ? buildLinkSources(results.pages) : new Map(),
    new Map()
  );

  // Grouped the way the page's own list reads: one row per check, with the
  // number of times it fired. Accessibility in particular fires many times on
  // one page, and eleven rows saying "colour contrast" is the repetition the
  // whole grouping exists to stop.
  const groups = new Map();
  for (const issue of withEv) {
    // Every audit type, not only SEO — a broken image on this page should carry
    // the same severity and advice here that the check it belongs to shows on
    // the tab above, rather than a bare type name and no fix.
    const seo = isAuditIssue(issue) ? describeSeoIssue(issue) : null;
    const name = seo ? seo.name : issue.type;
    const key = seo ? 'seo:' + seo.ruleId : 'type:' + issue.type;
    const state = stateOf(issue);
    const group = groups.get(key);
    if (group) {
      group.count++;
      group.items.push({ ...issue, state });
      if (state === 'new') group.newCount++;
    } else {
      groups.set(key, {
        key,
        name,
        type: issue.type,
        severity: seo ? seo.severity : null,
        category: seo ? seo.category : issue.type,
        why: seo ? seo.why : '',
        fix: seo ? seo.fix : '',
        count: 1,
        newCount: state === 'new' ? 1 : 0,
        items: [{ ...issue, state }],
      });
    }
  }

  // Incoming internal links: how many other crawled pages point here. Counted
  // over pages rather than over links so a nav that repeats the same href three
  // times on one page counts once, which is what "links to it" means.
  const incoming = results
    ? (results.pages || []).filter(
        (p) => !samePage(p.url, url) && (p.internalLinks || []).some((l) => samePage(l, url))
      ).length
    : null;

  const meta = page ? page.seoMeta || null : null;
  res.json({
    url: page ? page.url : url,
    version: run.version,
    status: page ? (page.status ?? null) : null,
    ok: page ? !!page.ok : null,
    title: page ? page.title || (meta && meta.title) || '' : '',
    resultsAvailable: !!page,
    summary: page
      ? {
          loadMs: page.loadMs ?? null,
          incomingInternalLinks: incoming,
          outgoingInternalLinks: (page.internalLinks || []).length,
          outgoingExternalLinks: (page.externalLinks || []).length,
          images: page.imageCount ?? null,
          requests: page.perf ? page.perf.requestCount : null,
          weightKB: page.perf ? page.perf.totalKB : null,
          lcp: page.vitals ? page.vitals.lcp : null,
          cls: page.vitals ? page.vitals.cls : null,
          // `canonical` and `markup` were added later than seoMeta itself, so a
          // run crawled before that reports them as unknown rather than absent.
          canonical: meta && 'canonical' in meta ? meta.canonical : undefined,
          markup: meta ? meta.markup : undefined,
          metaTitle: meta ? meta.title : null,
          metaDescription: meta ? meta.description : null,
          h1: meta ? meta.h1 : null,
          h1Count: meta ? meta.h1Count : null,
        }
      : null,
    issueCount: withEv.length,
    groups: [...groups.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
  });
});

// Visit one crawled page again, right now, and say what changed.
//
// The Crawled Pages table's Reaudit button. Semrush's version of it rewrites
// the audit; this one writes nothing at all — no run row, no issue row, no
// version bump, no stored payload touched. A run here is a numbered version
// that a client's spreadsheet came out of, and a button that quietly edits one
// after the fact means the spreadsheet and the dashboard stop agreeing.
//
// Three guards, each for a different failure:
//
//   - The URL must be one this run crawled. Without that this route is a way to
//     make the server fetch any address on the internet on request, which is
//     not a thing a QA dashboard should offer.
//   - Nothing else may be driving a browser (see lib/runner.js). A second
//     Chromium during a crawl inflates every load time that crawl records.
//   - The audits are set from what the run did to *this page*, not from the
//     site's settings now. SEO checks switched on since the run would otherwise
//     return findings the stored version never looked for, and all of them
//     would read as new.
app.post('/api/runs/:id/page/recheck', async (req, res) => {
  const id = idParam(req);
  const run = orNotFound(res, db.getRun(id), 'Run');
  if (!run) return;

  const url = String(req.query.url || bodyStr(req, 'url') || '');
  if (!url) {
    res.status(400).json({ error: 'A url is required' });
    return;
  }

  const results = db.getRunResults(run.id);
  if (!results) {
    res.status(409).json({
      error: 'The stored crawl for this version has been pruned, so there is nothing to compare a recheck against',
    });
    return;
  }

  const stored = (results.pages || []).find((p) => samePage(p.url, url));
  if (!stored) {
    res.status(404).json({ error: 'That page is not in this run' });
    return;
  }

  // `[]` means audited and clean; `null` or absent means never audited. The
  // difference is the whole point — re-running a check the stored version never
  // ran would report its findings as things that appeared since.
  const auditSeo = Array.isArray(stored.seo);
  const auditA11y = Array.isArray(stored.a11y);

  let fresh;
  try {
    fresh = await runner.runExclusive(() =>
      auditOnePage(stored.url, {
        auditSeo,
        auditA11y,
        linksOnly: results.mode === 'links',
      })
    );
  } catch (err) {
    // Caught here rather than left to the error middleware: an async throw out
    // of an Express 4 handler never reaches it, and the button would spin until
    // the browser gave up on the request.
    const busy = err && err.code === 'BROWSER_BUSY';
    res.status(busy ? 409 : 502).json({
      error: busy ? err.message : `The page could not be loaded: ${err && err.message ? err.message : String(err)}`,
    });
    return;
  }

  const mine = db.getRunIssues(id).filter((i) => i.url && samePage(i.url, url));
  let compared;
  try {
    compared = compareRecheck({
      stored,
      fresh,
      issues: mine,
      // The sitemap the crawl read, so the checks gated on it — noindex,
      // meta-nofollow, sitemap-bad-url — are judged rather than skipped.
      sitemapUrls: results.sitemapUrls || null,
      mode: results.mode || null,
    });
  } catch (err) {
    // Same reason as the catch above: nothing from here reaches the error
    // middleware on its own, and an unhandled rejection takes the server with
    // it. The page was already visited by this point — only the comparison
    // failed — so the failure says so.
    res.status(500).json({
      error: `The page was loaded but its result could not be compared: ${err && err.message ? err.message : String(err)}`,
    });
    return;
  }
  const { fixed, stillOpen, notRechecked, appeared } = compared;

  // Named the way the drill-down names them, so "missing meta description"
  // appears rather than the rule id or a bare "SEO".
  const say = (issue) => {
    const seo = issue.type === 'SEO' ? describeSeoIssue(issue) : null;
    return {
      key: issue.key,
      type: issue.type,
      name: seo ? seo.name : issue.type,
      detail: issue.detail || '',
      // Only set on the not-re-checked list, where the two reasons need
      // different sentences: one needs a full run, the other needs a fair
      // measurement.
      reason: issue.reason || null,
    };
  };

  res.json({
    url: stored.url,
    checkedAt: new Date().toISOString(),
    // Stated rather than implied: every client of this route must be able to
    // say "nothing was saved" without knowing how the route is implemented.
    stored: false,
    audited: { seo: auditSeo, accessibility: auditA11y },
    was: {
      status: stored.status ?? null,
      ok: !!stored.ok,
      error: stored.error || null,
      loadMs: stored.loadMs ?? null,
      issueCount: mine.length,
      auditIssueCount: mine.filter(isAuditIssue).length,
    },
    now: {
      status: fresh.status ?? null,
      ok: !!fresh.ok,
      error: fresh.error || null,
      loadMs: fresh.loadMs ?? null,
    },
    fixed: fixed.map(say),
    stillOpen: stillOpen.map(say),
    // Checks that need the rest of the site to mean anything. Reported as their
    // own list rather than folded into either of the two above, because they
    // were neither confirmed nor cleared — see lib/recheck.js.
    notRechecked: notRechecked.map(say),
    appeared: appeared.map(say),
  });
});

/* ---------------- Google Sheets export ---------------- */

const SHARE_KEY = 'google_share_emails';
const parseEmails = (raw) =>
  String(raw || '')
    .split(/[,\s;]+/)
    .map((e) => e.trim())
    .filter(Boolean);

app.get('/api/gsheets/status', (req, res) => {
  res.json({
    configured: sheetsConfigured(),
    serviceAccount: serviceAccountEmail(),
    keyPath: keyFilePath(),
    parentFolderId: parentFolderId(),
    impersonateUser: impersonateUser(),
    shareEmails: parseEmails(db.getSetting(SHARE_KEY)),
    sites: db.listSites().map((s) => ({ id: s.id, name: s.name, gsheetId: s.gsheet_id || '' })),
  });
});

// Point a site at a spreadsheet you own. Accepts a full Sheets URL or a bare id.
app.post('/api/sites/:id/gsheet-target', (req, res) => {
  const id = idParam(req);
  if (!orNotFound(res, db.getSite(id), 'Site')) return;

  const raw = bodyStr(req, 'spreadsheet').trim();
  const match = /\/spreadsheets\/d\/([A-Za-z0-9_-]+)/.exec(raw);
  const sheetId = match ? match[1] : raw;
  if (sheetId && !/^[A-Za-z0-9_-]{20,}$/.test(sheetId)) {
    res.status(400).json({ error: 'That does not look like a Google Sheets link or id' });
    return;
  }
  res.json(db.setSiteSheetId(id, sheetId || null));
});

const isEmail = (e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e);

app.post('/api/gsheets/settings', (req, res) => {
  const body = req.body || {};
  const has = (k) => hasField(body, k);

  if (has('shareEmails')) {
    const emails = parseEmails(body.shareEmails);
    const bad = emails.filter((e) => !isEmail(e));
    if (bad.length) {
      res.status(400).json({ error: `Not a valid email address: ${bad.join(', ')}` });
      return;
    }
    db.setSetting(SHARE_KEY, emails.join(', '));
  }

  if (has('parentFolderId')) {
    // Accept a pasted folder URL as well as a bare id — the URL is what you get
    // from Drive's address bar, so making people extract the id is needless.
    const raw = String(body.parentFolderId || '').trim();
    const match = /\/folders\/([A-Za-z0-9_-]+)/.exec(raw);
    db.setSetting('google_parent_folder_id', match ? match[1] : raw);
  }

  if (has('impersonateUser')) {
    const who = String(body.impersonateUser || '').trim();
    if (who && !isEmail(who)) {
      res.status(400).json({ error: `"${who}" is not a valid email address` });
      return;
    }
    db.setSetting('google_impersonate_user', who);
  }

  res.json({
    shareEmails: parseEmails(db.getSetting(SHARE_KEY)),
    parentFolderId: parentFolderId(),
    impersonateUser: impersonateUser(),
  });
});

// Export one run. Re-exporting returns the existing sheet rather than making a
// duplicate, unless `force` is set — otherwise a second click would strand
// whatever a colleague had already written in the first one.
//
// Not a super admin's, unlike the settings above: this is the "Create sheet"
// button in a site's version history, and running a site and getting its results
// out is what the dashboard is for. Switching the Sheets feature off does stop
// it — lib/features.js claims this path — because then there is no integration
// left to export through.
app.post('/api/runs/:id/gsheet', async (req, res) => {
  const run = orNotFound(res, db.getRun(idParam(req)), 'Run');
  if (!run) return;

  if (run.gsheet_url && !(req.body && req.body.force)) {
    res.json({ url: run.gsheet_url, existing: true });
    return;
  }
  const results = db.getRunResults(run.id);
  if (!results) {
    res.status(410).json({
      error: 'Detailed results for this version are no longer stored — run the site again to export it',
    });
    return;
  }
  try {
    const out = await exportRunToSheets({
      run,
      site: db.getSite(run.site_id),
      results,
      manual: markedChecklist(run),
      shareEmails: parseEmails(db.getSetting(SHARE_KEY)),
    });
    db.setRunSheetUrl(run.id, out.url);
    res.json(out);
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

// The design comparison as a Word document, for a Design Match run.
//
// The workbook is the audit view — three sheets of measurements. This is the
// other shape: a numbered list of findings a client can read, each with the
// screenshot under it, in a file that uploads to Drive as a document.
app.get('/api/runs/:id/design.docx', async (req, res) => {
  const id = idParam(req);
  const run = orNotFound(res, db.getRun(id), 'Run');
  if (!run) return;

  const results = db.getRunResults(id);
  if (!results) {
    res.status(410).json({
      error: 'Detailed results for this run are no longer stored — run the site again to get a fresh report',
    });
    return;
  }
  if (!results.visual) {
    res.status(409).json({
      error: 'This run did not compare the page against a design — only a Design Match run does',
    });
    return;
  }
  try {
    const site = db.getSite(run.site_id);
    const buf = await buildDesignDoc({ visual: results.visual, site, run });
    const name = designDocFilename(results.visual.pageUrl || results.startUrl, run.version, run.started_at);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
    res.send(buf);
  } catch (err) {
    res.status(500).json({ error: `Failed to build the document: ${err.message}` });
  }
});

// The same findings as the Word document, for reading in the dashboard without downloading it.
app.get('/api/runs/:id/design', (req, res) => {
  const run = orNotFound(res, db.getRun(idParam(req)), 'Run');
  if (!run) return;
  const results = db.getRunResults(run.id);
  if (!results) {
    res.status(410).json({ error: 'Detailed results for this run are no longer stored — run the site again to see its findings' });
    return;
  }
  if (!results.visual) {
    res.status(409).json({ error: 'This run did not compare the page against a design — only a Design Match run does' });
    return;
  }
  res.json(designFindingsView(results.visual));
});

app.get('/api/runs/:id/design/:index/shot', async (req, res) => {
  const run = orNotFound(res, db.getRun(idParam(req)), 'Run');
  if (!run) return;
  const index = parseInt(req.params.index, 10);
  const results = db.getRunResults(run.id);
  // Negative indexes are design sections missing from the page, pictured from the design itself.
  if (index < 0) {
    try {
      const png = await missingSectionShot(results && results.visual, -1 - index);
      if (!png) return res.status(404).json({ error: 'No picture of this section is stored' });
      sendImage(res, png, 'image/png', STORED_SHOT_CACHE);
    } catch (e) {
      console.error('[design shot]', e);
      res.status(500).json({ error: 'Could not cut the design picture.' });
    }
    return;
  }
  const rows = (results && results.visual && results.visual.sections && results.visual.sections.rows) || [];
  const shot = Number.isInteger(index) && rows[index] ? rows[index].annotatedPng : null;
  if (!shot) {
    res.status(404).json({ error: 'No screenshot stored for this section' });
    return;
  }
  // Stored as bare base64 (see shrinkVisualForStorage), so not through decodeDataUrl, which expects a data: prefix.
  sendImage(res, Buffer.from(String(shot), 'base64'), 'image/png', STORED_SHOT_CACHE);
});

// Excel report for a stored run. Only the newest few runs per site keep their
// full payload, so older runs report that their detail has been pruned.
app.get('/api/runs/:id/report.xlsx', async (req, res) => {
  const id = idParam(req);
  const run = orNotFound(res, db.getRun(id), 'Run');
  if (!run) return;

  const results = db.getRunResults(id);
  if (!results) {
    res.status(410).json({
      error: 'Detailed results for this run are no longer stored — run the site again to get a fresh report',
    });
    return;
  }
  try {
    // Include the manual checklist for this version, where one was filled in,
    // and the design comparison where the run performed one — a Design Match run
    // stores it on its results (lib/runner.js), which is what puts the Visual
    // Comparison and Sections sheets in this workbook rather than only in the
    // one Manual QA builds.
    const wb = await buildWorkbook(results, results.visual || null, markedChecklist(run));
    const base = reportFilename(results.startUrl);
    await sendWorkbook(res, wb, run.version ? base.replace(/\.xlsx$/, `-v${run.version}.xlsx`) : base);
  } catch (err) {
    res.status(500).json({ error: `Failed to build report: ${err.message}` });
  }
});

/* ---------------- Reviews ---------------- */

// A review is a page put in front of somebody for comment. Two halves:
//
//   /api/reviews…       the backoffice side — create, share, read, resolve
//   /api/review/:token  the guest side — no account, token is the credential
//
// See lib/reviews.js for the validation and for publicReview(), which decides
// what a guest is allowed to see.

// Where the share link points. Taken from the request rather than configured,
// so it is right on localhost, on a LAN address and behind a proxy alike.
//
// X-Forwarded-* first, because this server no longer faces the browser: the
// Next app proxies /api/* here and rewrites Host to this process's internal
// address. Reading the raw Host header would mint review links pointing at the
// API port, which nobody outside this machine can open. Falls back to Host for
// a direct call, which is what the tests and any curl against it do.
const originOf = (req) =>
  `${req.get('x-forwarded-proto') || req.protocol}://${req.get('x-forwarded-host') || req.get('host')}`;

// Load the page and work out how to present it: live in an iframe where the
// site allows framing, or as a stored full-page PNG where it doesn't. Either
// way the document height is measured, because that is what lets the review
// page lay the whole page out at once and keep pins in document coordinates.
async function captureReview(review, device, path = reviews.entryPathOf(review.url)) {
  const width = reviews.deviceWidth(device);
  // The page being commented on, which is not always the one the review opened
  // on: the reviewer browses the site and switches to commenting wherever they
  // got to. The origin comes from the review and only the path comes from the
  // request, so this cannot be pointed at another host — see targetFor().
  const pageUrl = targetFor(review.url, path).href;

  // Whether the site refuses framing is a fact about the site, so it is asked
  // on the review's own page and reused for the rest. Measured at 1.4s a time,
  // and pointless per page now that browsing always goes through the proxy —
  // this value only labels the review, it no longer decides anything.
  const { framable, reason } =
    path === reviews.entryPathOf(review.url)
      ? await checkFramable(pageUrl)
      : { framable: review.capture_mode === 'iframe', reason: review.frame_reason || null };
  const pageHeight = (page) =>
    page.evaluate(() =>
      Math.max(
        document.documentElement.scrollHeight,
        document.body ? document.body.scrollHeight : 0
      )
    );

  await shotSlot();
  try {
    // An image is stored for every capture, framable or not, because commenting
    // now happens on the image rather than on a live frame.
    //
    // That is not a preference. A live frame has to be laid out at its full
    // page height for a pin's Y to mean anything, and at that height the site's
    // own `position: fixed` overlays — cookie notices, promo modals — are sized
    // to a viewport thousands of pixels tall. They then cover the entire page
    // and swallow every click, and being cross-origin we cannot reach in to
    // dismiss them. The capture has none of that: dismissOverlays() ran while
    // it was taken. See lib/screenshot.js.
    //
    // One page load for the height and the image together, rather than
    // measuring and then screenshotting — a second visit can render differently.
    // JPEG, not PNG. Measured on a real product page: 798ms and 1.1MB against
    // 1210ms and 3.0MB, for a picture a reviewer reads and pins notes on. The
    // size is what matters most — a review can hold 25 pages at three widths,
    // and these blobs live in the database.
    const { height, shot } = await withPreparedPage(
      pageUrl,
      width,
      async (page) => ({
        height: await pageHeight(page),
        shot: await page.screenshot({ fullPage: true, type: 'jpeg', quality: CAPTURE_QUALITY }),
      }),
      // The whole page in view while it is photographed — see settle().
      { tall: true }
    );
    // `mode` no longer decides how the page is shown — it records whether the
    // site can be *browsed* live, which is the one thing framing still governs.
    return db.saveReviewCapture(review.id, {
      device,
      path,
      // The review's own page is the one the backoffice list reads off the
      // review row; a page a reviewer browsed to is not.
      primary: path === reviews.entryPathOf(review.url),
      width,
      mode: framable ? 'iframe' : 'shot',
      frameReason: reason,
      pageHeight: height,
      shot,
    });
  } finally {
    releaseShotSlot();
  }
}

/* ---------------- Where the reviewer is ---------------- */

// A document request rather than one for something inside a document. Browsers
// say so outright; the Accept header is the fallback for anything that does not.
const looksLikeDocument = (req) => {
  const dest = String(req.headers['sec-fetch-dest'] || '').toLowerCase();
  if (dest) return dest === 'iframe' || dest === 'document' || dest === 'frame';
  return /text\/html/i.test(String(req.headers.accept || ''));
};

// Per review *and* per reviewer: two people looking at the same review are on
// their own pages, and one must not move the other. In memory on purpose —
// this is where somebody is right now, not a record of anything.
const browsed = new Map(); // `${reviewId}:${ip}` -> { path, at }
const BROWSED_TTL_MS = 10 * 60 * 1000;

function rememberBrowsed(reviewId, ip, path) {
  browsed.set(`${reviewId}:${ip}`, { path, at: Date.now() });
  // Swept on write rather than on a timer: the map only grows when somebody is
  // browsing, so that is exactly when it is worth tidying.
  if (browsed.size > 500) {
    for (const [key, value] of browsed) {
      if (Date.now() - value.at > BROWSED_TTL_MS) browsed.delete(key);
    }
  }
}

// Stale means "no idea", not "the page they opened on": a reviewer who has not
// browsed at all should keep whatever the page already believes.
function lastBrowsed(reviewId, ip) {
  const hit = browsed.get(`${reviewId}:${ip}`);
  if (!hit || Date.now() - hit.at > BROWSED_TTL_MS) return null;
  return hit.path;
}

// A comment's page as an address on the real site — the proxy host is ours and
// means nothing outside a review, so a notification names the site's own URL.
const pageUrlOf = (review, path) => {
  try {
    return targetFor(review.url, path || reviews.entryPathOf(review.url)).href;
  } catch {
    return review.url;
  }
};

// The quality captures are stored at. High enough that body text is
// comfortable to read at 1:1 — which is what a reviewer does with it — and low
// enough that a full page is about a megabyte rather than three.
const CAPTURE_QUALITY = 82;

// JPEG starts FF D8 FF; PNG starts with its 8-byte signature. Anything else is
// not an image we wrote, and calling it a PNG is the old behaviour.
const imageTypeOf = (buffer) =>
  buffer && buffer.length > 2 && buffer[0] === 0xff && buffer[1] === 0xd8 ? 'image/jpeg' : 'image/png';

// Which device a review's own width corresponds to — the one captured on
// creation, and the width the review opens at.
// Falls back to the desktop width by name rather than to the head of the list,
// which is Wide — a width no review is created at and no stored pin belongs to.
const primaryDevice = (review) =>
  (
    reviews.DEVICES.find((d) => d.width === review.viewport_w) ||
    reviews.DEVICES.find((d) => d.key === 'desktop') ||
    reviews.DEVICES[0]
  ).key;

// A review as the backoffice reads it: the stored row plus the state it is
// actually in, which is derived (a passed deadline closes a review without
// anybody touching the row) rather than stored.
const withState = (review) => ({ ...review, state: reviews.effectiveStatus(review) });

// Validation errors from lib/reviews.js are the caller's fault and their message
// is written to be shown; anything else is ours and stays generic.
function reviewError(res, err) {
  if (err instanceof reviews.InvalidInput) {
    res.status(400).json({ error: err.message });
    return;
  }
  res.status(500).json({ error: err.message });
}

// Everything from here to "The guest side" is the backoffice: creating a share
// link, reading who said what, answering it. A plain account does not get it —
// the link it hands out is a credential, and revoking one is not an ordinary
// dashboard action. The guest endpoints further down are untouched by any of
// this, so a link already with a client keeps working either way.
app.get('/api/reviews', (req, res) => {
  const siteId = siteIdQuery(req);
  res.json({
    reviews: db.listReviews(siteId).map((r) => ({
      ...withState(r),
      shareUrl: reviews.shareUrl(originOf(req), r.token),
    })),
    labels: db.listReviewLabels(siteId),
    devices: reviews.DEVICES,
    // The comment-alert switch is offered in this panel as well as in Alerts:
    // it is a fact about reviews, and this is where somebody looks for it.
    // One stored setting, two places to reach it.
    notify: { configured: notifyConfigured(), comments: reviewCommentsNotify() },
    // Whether reviewers have to prove their address before commenting.
    // `available` is separate from `enabled` because the switch is useless
    // without a mail server: the panel needs to say which of "off" and "cannot
    // be on" it is looking at, and a control that silently does nothing is the
    // worst version of this.
    verify: { available: mailConfigured(), enabled: reviewers.verifyEnabled() },
  });
});

// The verification switch. Its own endpoint rather than a field on a review:
// it is one decision for the whole install, exactly like the comment-alert one
// it sits beside.
//
// Turning it on with no mail server is refused rather than stored. Stored, it
// would read as on in the panel while lib/reviewers.js resolved it to off, and
// the first anyone would hear of the difference is a client who cannot comment.
app.post('/api/review-settings', (req, res) => {
  if (hasField(req.body, 'verifyEmail')) {
    const on = !!req.body.verifyEmail;
    if (on && !mailConfigured()) {
      res.status(400).json({
        error:
          'Set up a mail server first — reviewers are sent a code by email, and there is nothing to send it with.',
      });
      return;
    }
    reviewers.setVerifyEnabled(on);
  }
  res.json({ available: mailConfigured(), enabled: reviewers.verifyEnabled() });
});

app.post('/api/reviews', async (req, res) => {
  let review;
  try {
    const input = reviews.validateReview({
      url: bodyStr(req, 'url'),
      title: bodyStr(req, 'title'),
      deadline: bodyStr(req, 'deadline'),
      device: bodyStr(req, 'device'),
    });
    // A review can hang off a site (so it is listed with it and inherits its
    // labels) or stand alone against a pasted URL.
    review = db.createReview({
      ...input,
      siteId: existingId(bodyStr(req, 'siteId'), db.getSite),
      runId: existingId(bodyStr(req, 'runId'), db.getRun),
      token: reviews.newReviewToken(),
      createdBy: req.user.id,
    });
  } catch (err) {
    reviewError(res, err);
    return;
  }

  // The link works from the moment it is created. Capturing is seconds of page
  // load, so a failure here leaves the review usable — opening it asks for the
  // capture again through POST /api/review/:token/capture, which is the only
  // route that takes one now.
  // Only the width it was created at. The other two are captured the first time
  // somebody actually asks for them, so creating a review stays one page load
  // rather than three.
  try {
    await captureReview(review, primaryDevice(review));
    review = db.getReview(review.id);
  } catch (err) {
    review = { ...review, capture_error: err.message };
  }
  res.status(201).json({
    review: withState(review),
    shareUrl: reviews.shareUrl(originOf(req), review.token),
  });
});

app.get('/api/reviews/:id', (req, res) => {
  const review = orNotFound(res, db.getReview(idParam(req)), 'Review');
  if (!review) return;
  const byComment = filesByComment(review.id);
  const mentions = db.reviewMentionsByComment(review.id);
  res.json({
    review: withState(review),
    shareUrl: reviews.shareUrl(originOf(req), review.token),
    // The share token, so the panel can build image URLs. Attached images are
    // served from the guest route — it is the one that exists, and a second
    // copy of it behind the session cookie would be two places to get the
    // scoping wrong. Nobody here is learning a secret: this panel already shows
    // the share link, and this is the row it came from.
    token: review.token,
    // The backoffice sees the reviewer's IP and email address; a guest never
    // does. Added here rather than in publicComment() for that reason — see the
    // note above it.
    comments: db
      .listReviewComments(review.id)
      .map((c) => ({
        ...reviews.publicComment(c, byComment.get(c.id) || [], mentions.get(c.id) || []),
        ip: c.ip,
        email: c.author_email || null,
        // Whether that address was proved when the comment was left. Shown
        // beside it, because an address nobody checked and one that received a
        // code are worth different amounts when you act on the feedback.
        verified: !!c.author_verified_at,
      })),
    labels: db.listReviewLabels(review.site_id),
  });
});

app.patch('/api/reviews/:id', (req, res) => {
  const review = orNotFound(res, db.getReview(idParam(req)), 'Review');
  if (!review) return;

  const patch = {};
  try {
    if (hasField(req.body, 'title')) {
      patch.title = reviews.validateReview({ url: review.url, title: bodyStr(req, 'title') }).title;
    }
    if (hasField(req.body, 'deadline')) {
      // Clearing a deadline must stay possible even though it is in the past by
      // then, so an empty value skips the not-in-the-past check.
      const raw = bodyStr(req, 'deadline');
      patch.deadline = raw ? reviews.validateDeadline(raw) : null;
    }
  } catch (err) {
    reviewError(res, err);
    return;
  }
  if (hasField(req.body, 'status')) {
    const status = bodyStr(req, 'status');
    if (!reviews.STATUSES.includes(status)) {
      res.status(400).json({ error: `Status must be one of: ${reviews.STATUSES.join(', ')}` });
      return;
    }
    patch.status = status;
  }
  res.json({ review: withState(db.updateReview(review.id, patch)) });
});

app.delete('/api/reviews/:id', deleteRoute(db.deleteReview, 'Review'));

// A comment from somebody signed in here — the same rows a guest writes, so
// both sides of the conversation sit in one thread.
app.post('/api/reviews/:id/comments', (req, res) => {
  const review = orNotFound(res, db.getReview(idParam(req)), 'Review');
  if (!review) return;
  try {
    const c = reviews.normaliseComment(
      {
        ...req.body,
        authorName: bodyStr(req, 'authorName') || req.user.username,
        // Their account's address, since the comment requires one and they are
        // signed in. Overridable only by sending one, which the backoffice does
        // not — the fallback is the normal path here, not the exception.
        authorEmail: bodyStr(req, 'authorEmail') || req.user.email,
      },
      { pageHeight: review.page_height, labels: db.listReviewLabels(review.site_id) }
    );
    const saved = db.addReviewComment(review.id, {
      ...c,
      authorUser: req.user.id,
      // A signed-in user's address comes from their account, not from a box on
      // this page — it is the address their own password reset goes to. That is
      // proved by a different route than a guest's code, but it is proved, and
      // marking it otherwise would show staff replies as the doubtful ones.
      verifiedAt: new Date().toISOString(),
    });
    res.status(201).json({ comment: reviews.publicComment(saved) });
  } catch (err) {
    reviewError(res, err);
  }
});

app.post('/api/reviews/comments/:id/status', (req, res) => {
  const comment = orNotFound(res, db.getReviewComment(idParam(req)), 'Comment');
  if (!comment) return;
  const status = readCommentStatus(req, res);
  if (!status) return;

  const updated = db.setReviewCommentStatus(comment.id, status, req.user.username);
  res.json({ comment: reviews.publicComment(updated) });
});

app.delete('/api/reviews/comments/:id', deleteRoute(db.deleteReviewComment, 'Comment'));

/* ---------------- Review labels ---------------- */

// Under their own path rather than /api/reviews/labels, so the word "labels"
// can never be read as a review id by the route above.
app.get('/api/review-labels', (req, res) => {
  res.json({ labels: db.listReviewLabels(siteIdQuery(req)) });
});

app.post('/api/review-labels', (req, res) => {
  const siteId = existingId(bodyStr(req, 'siteId'), db.getSite);
  let input;
  try {
    input = reviews.validateLabel(req.body);
  } catch (err) {
    reviewError(res, err);
    return;
  }
  // Already offered here, so hand that one back rather than making a second
  // row with the same name — two identical labels in a picker is a vocabulary
  // nobody can use.
  const existing = reviews.labelNamed(db.listReviewLabels(siteId), input.name);
  if (existing) {
    res.status(200).json({ label: existing, existed: true });
    return;
  }
  res.status(201).json({ label: db.createReviewLabel({ siteId, ...input }) });
});

app.delete('/api/review-labels/:id', deleteRoute(db.deleteReviewLabel, 'Label'));

/* ---------------- The guest side ---------------- */

// Resolve the token in the path. Everything past this point has already
// established that the caller holds a valid, live share link — and a caller who
// doesn't is throttled, so the token space cannot be walked.
//
// Answers 404 for a malformed, unknown, deleted or throttled token alike: a
// guest has no legitimate use for the difference, and telling them apart is
// exactly what makes a token space searchable.
function resolveReviewToken(req, res) {
  const keys = [`review-token:${req.ip}`];
  const limit = checkRateLimit(keys);
  if (limit.locked) {
    res.setHeader('Retry-After', String(limit.retryAfterSec));
    res.status(404).json({ error: 'Review not found' });
    return null;
  }

  const token = String(req.params.token || '');
  const review = reviews.looksLikeToken(token) ? db.reviewByToken(token) : null;
  if (!review || !reviews.tokenMatches(token, review.token)) {
    recordFailure(keys);
    res.status(404).json({ error: 'Review not found' });
    return null;
  }
  clearFailures(keys);
  return review;
}

// The same, for the two guest endpoints that *write*. A review that is paused,
// closed or past its deadline still reads, but takes nothing new — and says
// which of those it is, so the page can explain itself.
function resolveOpenReview(req, res) {
  const review = resolveReviewToken(req, res);
  if (!review) return null;

  const state = reviews.effectiveStatus(review);
  if (state !== 'open') {
    res.status(409).json({ error: reviews.statusReason(state), status: state });
    return null;
  }
  return review;
}

/* ---------------- Who is commenting ----------------
 *
 * A review link has no account behind it, so until now the address on a comment
 * was whatever was typed. These two endpoints mail a one-time code and take it
 * back, which settles the question instead of guessing at it — see
 * lib/reviewers.js for why that is the approach.
 *
 * What comes out is a token that says "this browser reads that mailbox". It is
 * not access to anything: the link is still the only credential for the review,
 * and this only decides whose name and address go on the feedback.
 */

// The reviewer behind a request, as far as this server can prove — or null,
// which is what a missing, malformed, unknown and expired token all mean. An
// expired row is deleted on the way past rather than left to the hourly sweep,
// so a browser that keeps presenting a dead token stops finding it.
function reviewerFrom(req) {
  const token = String(req.get('x-reviewer-token') || '');
  if (!reviewers.looksLikeReviewerToken(token)) return null;
  const hash = reviewers.hashToken(token);
  const row = db.reviewerSessionByHash(hash);
  if (!row) return null;
  if (reviewers.isExpired(row.expires_at)) {
    db.deleteReviewerSession(hash);
    return null;
  }
  return row;
}

// Refuse a write that needs a proved address and hasn't got one. `needsVerification`
// is what the review page watches for: it reopens the dialog with the reviewer's
// text still in the composer, rather than showing an error they cannot act on.
function needsVerification(res, message) {
  res.status(403).json({ error: message, needsVerification: true });
}

// Ask for a code. Sends mail, so it is capped per address *and* per caller —
// an unthrottled endpoint here is a way to use our mail server to post into
// somebody else's inbox.
app.post('/api/review/:token/identity/code', async (req, res) => {
  const review = resolveOpenReview(req, res);
  if (!review) return;

  // Answered plainly rather than by pretending to send. A page left open when
  // the switch was turned off would otherwise sit waiting for a code that is
  // never coming.
  if (!reviewers.verificationRequired()) {
    res.status(409).json({ error: 'Email verification is not switched on here.' });
    return;
  }

  let email;
  try {
    email = reviews.validateEmail(bodyStr(req, 'email'), 'Your email');
  } catch (err) {
    reviewError(res, err);
    return;
  }

  const rate = reviewers.checkCodeRequestRate([`email:${email}`, `ip:${req.ip}`]);
  if (!rate.allowed) {
    res.setHeader('Retry-After', String(rate.retryAfterSec));
    res.status(429).json({
      error: `That is a lot of codes at once — try again in ${Math.ceil(rate.retryAfterSec / 60)} minute(s).`,
    });
    return;
  }

  const code = reviewers.newCode();
  db.createReviewerCode({
    email,
    codeHash: reviewers.hashCode(email, code),
    expiresAt: reviewers.codeExpiry(),
    ip: req.ip,
  });

  try {
    await sendReviewerCode({
      to: email,
      code,
      reviewTitle: review.title,
      ttlMs: reviewers.CODE_TTL_MS,
    });
  } catch (err) {
    // Unlike /api/auth/forgot, a failure here is reported. That endpoint hides
    // whether an address has an account; this one has nothing to hide — any
    // address may be verified — and the reviewer is sitting on a spinner
    // waiting to be told what happened.
    console.error(
      `[review] Could not send a verification code to ${email}:`,
      err && err.message ? err.message : err
    );
    res.status(502).json({
      error: 'We could not send the code. Check the address, or try again in a moment.',
    });
    return;
  }

  // Never the code itself, and no hint about whether this address has verified
  // before: the reply is the same either way.
  res.json({ sent: true, expiresInSec: Math.round(reviewers.CODE_TTL_MS / 1000) });
});

// Spend a code and mint the session. Six digits is a million values, so what
// keeps this safe is the attempt counter on the row and the ten-minute window,
// not the size of the code — see lib/reviewers.js.
app.post('/api/review/:token/identity/verify', (req, res) => {
  const review = resolveOpenReview(req, res);
  if (!review) return;

  // Second ceiling, above the per-code counter: without it, somebody could ask
  // for code after code and spend the full five guesses on each.
  const rate = reviewers.checkVerifyRate(`ip:${req.ip}`);
  if (!rate.allowed) {
    res.setHeader('Retry-After', String(rate.retryAfterSec));
    res.status(429).json({ error: 'Too many attempts. Try again shortly.' });
    return;
  }

  let email;
  try {
    email = reviews.validateEmail(bodyStr(req, 'email'), 'Your email');
  } catch (err) {
    reviewError(res, err);
    return;
  }

  const code = bodyStr(req, 'code').trim();
  const row = db.reviewerCode(email);

  // "Ask for a new one" and "look again" are different instructions, so a dead
  // code says which. Nothing here reveals whether a code was ever sent to this
  // address — all three of never-asked, spent and expired are the same reply.
  const stale = () =>
    res.status(400).json({ error: 'That code has expired. Ask for a new one.', expired: true });
  const wrong = () =>
    res.status(400).json({ error: 'That code is not right. Check the email and try again.' });

  if (!row || row.used_at) {
    stale();
    return;
  }
  if (reviewers.isExpired(row.expires_at)) {
    db.deleteReviewerCode(row.id);
    stale();
    return;
  }
  // A malformed entry costs nothing: it cannot be the code, and charging an
  // attempt for a mistyped length would spend the reviewer's five on nothing.
  if (!reviewers.looksLikeCode(code)) {
    wrong();
    return;
  }

  if (!reviewers.codeMatches(email, code, row.code_hash)) {
    const spent = db.bumpReviewerCodeAttempt(row.id);
    if (spent >= reviewers.MAX_CODE_ATTEMPTS) {
      db.deleteReviewerCode(row.id);
      res
        .status(429)
        .json({ error: 'Too many wrong codes. Ask for a new one.', expired: true });
      return;
    }
    wrong();
    return;
  }

  // Conditional, so two tabs submitting the same code cannot both be handed a
  // session off one proof.
  if (!db.useReviewerCode(row.id)) {
    stale();
    return;
  }

  const token = reviewers.newReviewerToken();
  const expiresAt = reviewers.sessionExpiry();
  db.createReviewerSession({
    tokenHash: reviewers.hashToken(token),
    email,
    expiresAt,
    ip: req.ip,
  });
  res.json({ token, email, expiresAt });
});

// open/resolved is the whole vocabulary; anything else is a client bug.
// The status a request is asking for, or null once it has answered 400 itself.
// The vocabulary lives in lib/reviews.js and is the same list the page builds
// its chips from — see publicReview — so neither side can invent a state the
// other does not know.
function readCommentStatus(req, res) {
  const status = reviews.validCommentStatus(bodyStr(req, 'status'));
  if (!status) {
    res.status(400).json({
      error: 'Status must be one of: ' + reviews.COMMENT_STATUSES.map((s) => s.key).join(', '),
    });
    return null;
  }
  return status;
}

// The label a request is asking for, checked against the vocabulary this
// review offers. An empty value is "no label", which is a legitimate thing to
// ask for — untagging is how a reviewer corrects a tag they picked in a hurry
// — so it returns null for that and false for a name nobody offers.
function readCommentLabel(req, review) {
  const name = bodyStr(req, 'label').replace(/\s+/g, ' ').trim();
  if (!name) return null;
  const known = db.listReviewLabels(review.site_id).some((l) => l.name === name);
  return known ? name : false;
}

// The account a comment is being handed to, checked against the roster the same
// way. Guests never reach this — both callers gate on a backoffice session
// first — but it is checked regardless, because an unchecked assignee is a
// free-text column somebody can write anything into.
function readCommentAssignee(req) {
  const name = bodyStr(req, 'assignee').replace(/\s+/g, ' ').trim();
  if (!name) return null;
  const hit = db.listUsers().find((u) => u.is_active && u.username === name);
  return hit ? hit.username : false;
}

// Every attached image on a review, grouped by the comment it belongs to. One
// query for the lot rather than one per comment — see db.listReviewFiles.
function filesByComment(reviewId) {
  const out = new Map();
  for (const row of db.listReviewFiles(reviewId)) {
    const list = out.get(row.comment_id);
    if (list) list.push(attachments.publicFile(row));
    else out.set(row.comment_id, [attachments.publicFile(row)]);
  }
  return out;
}

// Everyone `@` may offer on one review: the people already in its conversation,
// and the accounts in the backoffice. Built in full — addresses and all —
// because the POST route has to resolve an id back to somewhere to write. What
// reaches a browser is publicPerson()'s three fields; see lib/reviews.js.
//
// Inactive accounts are left out for the same reason they are left out of the
// assignee list: mentioning somebody who can no longer sign in is a message
// that goes nowhere.
function mentionablePeople(review, req = null) {
  return reviews.mentionablePeople({
    reviewers: db.listReviewAuthors(review.id),
    users: db.listUsers().filter((u) => u.is_active),
    // Who is asking, so they can be kept out of their own picker. Two ways to
    // be somebody here and either will do: signed in to the backoffice, or a
    // reviewer who has proved their address. A guest on an install with
    // verification off stays anonymous and is not marked — the list is then
    // exactly what it was before, which is untidy rather than wrong.
    me: req ? { ...meFromSession(req), ...meFromReviewer(req) } : null,
  });
}

const meFromSession = (req) => {
  const user = readSession(req).user;
  return user ? { username: user.username, email: user.email || null } : {};
};

const meFromReviewer = (req) => {
  const reviewer = reviewerFrom(req);
  return reviewer ? { email: reviewer.email } : {};
};

// The ceilings, published so the page can enforce them before spending a
// reviewer's upload on a refusal. They are still enforced on this side — a
// limit a client is trusted to apply is not a limit — but meeting one should
// look like a greyed-out button, not a comment that fails after the typing.
//
// `types` is what this server will *store*, which is not what the file picker
// should accept: an upload arrives as anything and leaves as PNG or JPEG, so
// the picker is told the readable formats and the reviewer is not puzzled by a
// WebP the box refuses to open.
const uploadLimits = (reviewId) => ({
  maxFiles: attachments.MAX_FILES,
  maxBytes: attachments.MAX_FILE_BYTES,
  accept: [...attachments.READABLE_MIMES],
  // What is left of this review's budget, so a full review can grey the button
  // out and say why rather than taking an upload it is about to refuse.
  remainingBytes: Math.max(0, attachments.MAX_REVIEW_BYTES - db.reviewFileBytes(reviewId)),
});

app.get('/api/review/:token', (req, res) => {
  const review = resolveReviewToken(req, res);
  if (!review) return;
  res.json({
    ...reviews.publicReview(review, db.listReviewComments(review.id), {
      labels: db.listReviewLabels(review.site_id),
      // This route is outside the auth gate, so a session is not resolved for
      // us — but somebody signed in may well be looking at the review, and the
      // page is entitled to know which of the two it is talking to. Read it
      // here rather than making the page ask /api/auth/status separately, which
      // would be a second round trip to answer a question this response is
      // already shaped to carry. Nothing in the bar is gated on it at the
      // moment; it stays because it is part of the published review contract.
      canManage: !!readSession(req).user,
      captures: db.listReviewCaptures(review.id),
      filesByComment: filesByComment(review.id),
      // Who a comment may be handed to. Built for everyone and then dropped by
      // publicReview unless the viewer is signed in — the staff roster is not
      // something a link holder is entitled to. Inactive accounts are left out:
      // assigning work to somebody who can no longer sign in is a comment that
      // goes quiet.
      assignees: db.listUsers().filter((u) => u.is_active).map((u) => u.username),
      // Who `@` offers. Unlike `assignees` this is published to guests too —
      // see mentionablePeople in lib/reviews.js for that decision and what it
      // costs. Addresses are stripped there, not here.
      people: mentionablePeople(review, req),
      mentionsByComment: db.reviewMentionsByComment(review.id),
    }),
    // Spread alongside rather than passed in, so publicReview()'s answer stays
    // an allow-list of stored fields: these two are facts about *this server*,
    // not about the review.
    ...browseTarget(req, review),
    // The page this reviewer last asked the proxy for, so commenting can open
    // it even if the frame's own message never arrived. Null when they have not
    // browsed, which means "no idea" rather than "the page they opened on".
    browsedPath: lastBrowsed(review.id, req.ip),
    // Whether a code is going to be asked for before this person can comment.
    // The page needs it up front so the composer can say so, rather than letting
    // somebody write three paragraphs and meet the requirement on submit.
    requiresVerification: reviewers.verificationRequired(),
    // The address this browser has already proved, if any. Answered here rather
    // than at an endpoint of its own because the page asks the moment it loads,
    // and a second round trip to learn one string is a round trip. Null also
    // means "the token you sent is no longer good" — which is the page's cue to
    // forget it.
    verifiedEmail: (reviewerFrom(req) || {}).email || null,
    // What the upload box may accept, and how much room this review has left.
    upload: uploadLimits(review.id),
  });
});

// One attached image. Open to guests for the same reason the capture is: the
// link is the credential, and a reviewer reading feedback has to be able to see
// the screenshot it is about.
//
// What keeps it safe is two things this route does not do. It does not take a
// path or a filename — only an integer id, resolved through the review, so
// there is nothing here to traverse. And it does not echo a stored
// Content-Type: the value is checked against the two this app writes, so a row
// edited by hand cannot turn into a header that makes a browser run something.
app.get('/api/review/:token/file/:id', (req, res) => {
  const review = resolveReviewToken(req, res);
  if (!review) return;

  const id = Number.parseInt(req.params.id, 10);
  // Scoped to this review in the query itself — holding one link must not read
  // another review's pictures. See db.getReviewFile.
  const file = Number.isInteger(id) ? db.getReviewFile(review.id, id) : null;
  if (!file) {
    res.status(404).json({ error: 'No such image on this review' });
    return;
  }
  if (!attachments.SERVABLE.has(file.mime)) {
    res.status(415).json({ error: 'That image is stored in a format this server will not serve' });
    return;
  }

  // An attachment never changes once written — a new upload is a new row with a
  // new id — so it can be cached hard. Private, because the link is the only
  // thing standing between this picture and anybody.
  sendImage(res, file.bytes, file.mime, STORED_SHOT_CACHE);
});

// The same fact on its own, for the moment it is needed: the reviewer has just
// asked to comment, and the answer decides which page is captured. A whole
// review payload to learn one path would be wasteful at that moment.
app.get('/api/review/:token/where', (req, res) => {
  const review = resolveReviewToken(req, res);
  if (!review) return;
  res.json({ path: lastBrowsed(review.id, req.ip) });
});

// Where Browse should point for a site that refuses framing, and whether that
// frame may be trusted with its own storage.
//
// `isolated` is false when no second origin could be worked out — then the
// proxied page would be served from the app's own origin, and the frame must
// not be granted allow-same-origin, because the reviewed site's scripts would
// otherwise be able to call this API with a signed-in admin's cookies.
// Bumped whenever the shape of the review payload changes.
//
// The two halves are separate processes, and the front end compiles its copy of
// this in at build time while the API reads it at run time. Restart one without
// rebuilding the other and the mismatch does not announce itself — it looks
// like a broken feature, because the page quietly falls back to whatever the
// missing field used to mean. This has cost real debugging time three times
// over, so the page now says so instead.
//
// 6 adds `fluid` to each device, which browsing reads to decide whether the
// width is a floor or a column. A page built against 5 does not read it, so on
// this API it would show the Wide width and then browse every width as a
// column — Desktop included, which is a feature it had before.
//
// 7 adds `requiresVerification` and `verifiedEmail`. A page built against 6
// reads neither, so it would never ask for a code and every comment it posted
// would be refused — a review that silently takes no feedback, which is the
// exact failure this counter exists to catch.
//
// 8 adds `files` to every comment and the limits a page needs to police its own
// upload box before sending one. A page built against 7 reads neither, so it
// would show no attachments at all — feedback that looks like it is missing the
// screenshot it is talking about — and would offer no way to add one.
//
// 9 replaces the two comment statuses with four, and adds `statuses`,
// `assignees`, and `assignee`/`env` on every comment. A page built against 8
// knows only "open" and "resolved": a comment moved to In Progress would read
// as neither, so it would vanish from a list filtered either way — feedback
// that has quietly disappeared, which is the worst of the failures this
// counter exists to catch.
//
// 10 adds `people` — who `@` may name — and `mentions` on every comment. A page
// built against 9 offers no picker, so a reviewer cannot call anybody into a
// thread and nobody is emailed; and it would render a mention as plain text,
// which is merely dull rather than wrong.
const REVIEW_CONTRACT = 10;

// Where review proxy hosts live. Read once at startup — see parseProxyBase().
const PROXY_BASE = parseProxyBase(process.env.PROXY_BASE);

function browseTarget(req, review) {
  const app = originOf(req);
  const distinct = proxyOrigin(app);
  return {
    // Kept for the older single-document proxy, which still serves sites that
    // are not client-routed if the host-mirroring one is ever unavailable.
    proxyUrl: `${distinct || app}/api/review/${encodeURIComponent(req.params.token)}/page`,
    proxyIsolated: !!distinct,
    // The label the whole site is served under — see lib/siteproxy.js. Only the
    // label: the *host* is built in the browser, because the browser is the only
    // one that reliably knows it. Behind the front end's proxy this process sees
    // its own internal address, not the one the reviewer typed. Withheld under
    // PROXY_BASE=off, which sends the frame to proxyUrl above instead.
    proxyKey: PROXY_BASE === false ? null : review.proxy_key || null,
    // Where proxy hosts live, if PROXY_BASE says. Null means "a subdomain of
    // whatever address you are on", which the browser works out for itself.
    proxyBase: PROXY_BASE ? PROXY_BASE.host : null,
    proxyProtocol: PROXY_BASE ? PROXY_BASE.protocol : null,
    contract: REVIEW_CONTRACT,
  };
}

// Capture a width nobody has asked for yet. Open to guests, because switching
// to the phone layout is an ordinary thing for a reviewer to do and it cannot
// be done without a capture.
//
// What keeps that safe is that the work is *bounded*, not throttled. `device`
// must be one of three known widths and `path` is capped at
// db.MAX_CAPTURED_PATHS pages per review, and anything already captured is
// returned rather than re-shot — so the ceiling is three widths times that cap,
// however many times anyone clicks. There is no way to re-shoot a capture that
// already exists, which is what keeps that ceiling a ceiling. Browsing itself
// costs nothing: only commenting on a page that has never been captured does.
// The rate limit below is to stop the same capture being started over and over
// while it is in flight.
app.post('/api/review/:token/capture', async (req, res) => {
  const review = resolveReviewToken(req, res);
  if (!review) return;

  const device = bodyStr(req, 'device');
  if (!reviews.isDevice(device)) {
    res.status(400).json({ error: 'Unknown device width' });
    return;
  }
  const path = bodyStr(req, 'path')
    ? reviews.normalisePath(bodyStr(req, 'path'))
    : reviews.entryPathOf(review.url);
  // Already there: no work, and no reason to make the reviewer wait.
  //
  // "There" means an image and a height, not merely a row. A capture taken
  // before images were stored for framable sites has a height but no picture,
  // and commenting now happens on the picture — so those have to be taken
  // again rather than reported as done.
  const existing = db.getReviewCapture(review.id, device, path);
  if (existing && existing.has_shot && existing.page_height) {
    res.json({ ok: true, device, path, mode: existing.mode, pageHeight: existing.page_height });
    return;
  }

  // A new page, so the cap applies. Eviction drops the least recently captured
  // page nobody has commented on; a review whose pages all hold comments has no
  // room to give, and is told so rather than quietly losing somebody's
  // feedback. Browsing is unaffected either way.
  if (!db.makeRoomForCapture(review.id, reviews.entryPathOf(review.url))) {
    res.status(409).json({
      error:
        `This review has reached its limit of ${db.MAX_CAPTURED_PATHS} pages. ` +
        'You can still browse, and still comment on a page that already has comments.',
    });
    return;
  }

  const rate = reviews.checkCommentRate(`capture:${review.id}:${req.ip}`);
  if (!rate.allowed) {
    res.setHeader('Retry-After', String(rate.retryAfterSec));
    res.status(429).json({ error: 'Still working on that — try again shortly.' });
    return;
  }

  try {
    const capture = await captureReview(review, device, path);
    res.json({ ok: true, device, path, mode: capture.mode, pageHeight: capture.page_height });
  } catch (err) {
    res.status(502).json({ error: `Could not capture the page at that width: ${err.message}` });
  }
});

// The stored page image, for a site that cannot be framed. Streamed through the
// token rather than exposed by review id, so the image is no more reachable
// than the review it belongs to.
/* ---------------- The site proxy ---------------- */

// Every request made against a review's own hostname. The Next middleware sends
// them here with the path untouched; see lib/siteproxy.js for why the path has
// to survive, and web/proxy.ts for the routing.
//
// There is no URL to validate: the origin comes from the review and the path
// comes from the request, so this cannot be pointed anywhere else.
async function siteProxy(req, res) {
  const first = (name) => String(req.headers[name] || '').split(',')[0].trim();
  const key = String(req.params.key || '');

  // Only on the review's own hostname. The path is reachable on the app's
  // hostname too, because Next proxies all of /api/* — and there the browser
  // sends this app's session cookie, which is forwarded upstream with the
  // site's own, and the site's scripts run as this app. Measured: an admin
  // opening /api/site-proxy/<key>/… on the app's host handed their session to
  // the reviewed site. web/proxy.ts sets x-forwarded-host on the real route.
  if (proxyKeyFromHost(first('x-forwarded-host') || req.headers.host) !== key) {
    res.status(404).type('text/plain').send('No such review');
    return;
  }

  const review = db.reviewByProxyKey(key);
  if (!review) {
    res.status(404).type('text/plain').send('No such review');
    return;
  }

  // Whether a `Secure` cookie is usable, which decides whether the site's
  // cookies can be partitioned — see rescopeCookie().
  //
  // Read from the forwarded protocol and host, not req.protocol/req.host: this
  // process sits behind the front end and always sees plain http on its own
  // loopback port, so its own view would say "insecure" on a perfectly good
  // HTTPS deployment — and, in development, would not recognise localhost —
  // quietly disabling the cookies the site needs. web/proxy.ts forwards both.
  const secureContext = canCarrySecureCookies(
    first('x-forwarded-proto') || req.protocol,
    first('x-forwarded-host') || req.headers.host
  );

  const rest = req.params.rest ? `/${req.params.rest}` : '/';
  const search = req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?')) : '';
  const target = targetFor(review.url, rest + search);

  // Remember which page of the site this reviewer asked for, when the request
  // is for a page rather than for something on it.
  //
  // The frame announces its own navigation to the review page, and mostly that
  // arrives — but it is a message across origins from a document that is being
  // replaced, and a lost one used to mean commenting opened the wrong page.
  // This is the same fact, observed from the side that cannot lose it: the
  // proxy is what served the page.
  if (req.method === 'GET' && looksLikeDocument(req)) {
    rememberBrowsed(review.id, req.ip, rest + search);
  }

  // Every method, because a site is not usable read-only: a search box is a
  // GET, but a filter, a basket and a newsletter sign-up are POSTs. The body is
  // handed to fetch as the request stream rather than buffered, which is why
  // the JSON parser is skipped for this path.
  const hasBody = !['GET', 'HEAD'].includes(req.method);
  let upstream;
  try {
    upstream = await fetch(target.href, {
      method: req.method,
      headers: upstreamRequestHeaders(req.headers, { host: target.host, userAgent: UA }),
      body: hasBody ? req : undefined,
      duplex: hasBody ? 'half' : undefined,
      redirect: 'manual',
      signal: AbortSignal.timeout(30000),
    });
  } catch (err) {
    res.status(502).type('text/plain').send(
      err.name === 'TimeoutError' ? 'The site took too long to answer' : `Could not reach the site: ${err.message}`
    );
    return;
  }

  // A redirect to somewhere on the same site is turned into a *path*, which the
  // browser resolves against the address it is already on — the proxy host.
  // That avoids naming the host at all: behind the front end's proxy this
  // process sees only its own internal address. Anywhere else is passed through
  // as-is, because leaving the proxy for a third-party site is correct.
  const location = upstream.headers.get('location');
  if (location) {
    let to = location;
    try {
      const abs = new URL(location, target);
      if (abs.origin === target.origin) to = `${abs.pathname}${abs.search}${abs.hash}`;
    } catch {
      /* leave a header we cannot parse alone */
    }
    res.status(temporaryStatus(upstream.status));
    for (const [k, v] of Object.entries(proxyResponseHeaders(upstream.headers, { secureContext }))) {
      if (k.toLowerCase() !== 'location') res.setHeader(k, v);
    }
    res.setHeader('Location', to);
    // Never let a redirect be remembered. 301 and 308 are cacheable for ever by
    // default, and Chrome does keep them — so a single wrong hop from this proxy
    // burns itself into the reviewer's browser and keeps looping long after the
    // bug is fixed, with a hard reload no help. Measured on exactly that: a
    // trailing-slash mistake that outlived its own fix. The site's redirect is
    // still followed, it just costs one request instead of being permanent.
    res.setHeader('Cache-Control', 'no-store');
    res.end();
    return;
  }

  for (const [k, v] of Object.entries(proxyResponseHeaders(upstream.headers, { secureContext }))) {
    res.setHeader(k, v);
  }
  res.status(upstream.status);
  // This document is meant to be framed by the review page, which is on a
  // different origin — so the app's blanket SAMEORIGIN must not apply here.
  res.removeHeader('X-Frame-Options');
  res.setHeader('Cache-Control', 'no-store');

  const type = upstream.headers.get('content-type') || '';
  if (!isHtml(type) || req.method === 'HEAD') {
    // Assets stream straight through: nothing in them needs rewriting, because
    // relative URLs already resolve back onto this host.
    const body = Buffer.from(await upstream.arrayBuffer());
    res.end(req.method === 'HEAD' ? undefined : body);
    return;
  }

  const html = await upstream.text();
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(rewriteProxiedHtml(html, { origin: target.origin }));
}

// Every method and every path under the key. `app.all` rather than a list,
// because whatever the site does to itself has to reach it.
app.all('/api/site-proxy/:key', siteProxy);
app.all('/api/site-proxy/:key/:rest(*)', siteProxy);

// The reviewed page, served from here so it can be framed and used.
//
// This is the only route that fetches a URL on a caller's behalf, so the guard
// is the point of it: lib/proxy.js resolveTarget() refuses anything that is not
// on the origin the review already points at, and the landing URL is checked
// again after redirects. See the long note at the top of that file.
//
// The site's cookies live here too, scoped to this review's path (see
// reviewCookiePath) so two reviewed sites sharing the app's hostname cannot read
// each other's. They are what make a consent banner or a currency choice stick:
// sent upstream with each page, set from each response, and — because the site
// typically sets one and then redirects — redirects are handed back to the
// browser one hop at a time instead of followed here, where the cookie would
// be dropped between hops.
//
// Failures come back as a page, not JSON: what reads this is a reviewer looking
// at the frame. See proxyErrorPage().
const MAX_PAGE_REDIRECTS = 10;
const reviewCookiePath = (token) => `/api/review/${encodeURIComponent(token)}/`;
// Sent to the site only, never set in the browser. See redirectsToItself().
const CACHE_BYPASS_COOKIE = 'site_tester_visit=1';

function sendFramePage(req, res, status, html) {
  res.status(status);
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  sandboxUnlessFramed(req, res);
  res.send(html);
}

app.get('/api/review/:token/page', async (req, res) => {
  const review = resolveReviewToken(req, res);
  if (!review) return;

  let target;
  try {
    target = resolveTarget(review.url, req.query.u);
  } catch (err) {
    if (err instanceof InvalidTarget) {
      sendFramePage(req, res, 400, proxyErrorPage({ url: review.url, reason: `${err.message}.` }));
    } else {
      res.status(500).json({ error: err.message });
    }
    return;
  }

  // The page the reviewer was on when they followed a link — see via() in
  // lib/proxy.js. Only ever one of the site's own pages: anything else is
  // dropped rather than refused, since it is a courtesy to the site, not a
  // requirement of the request.
  let referer = null;
  if (req.query.r) {
    try {
      referer = resolveTarget(review.url, req.query.r).href;
    } catch {
      referer = null;
    }
  }
  const hops = Math.max(0, parseInt(req.query.n, 10) || 0);

  const cookie = withoutCookies(req.headers.cookie, [SESSION_COOKIE]);
  const fetchPage = (extraCookie) => {
    const sent = [cookie, extraCookie].filter(Boolean).join('; ');
    return fetch(target.href, {
      redirect: 'manual',
      headers: {
        // Presented as an ordinary browser, because a site that thinks it is
        // talking to a bot serves something nobody wants to review.
        'User-Agent': UA,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': String(req.headers['accept-language'] || 'en-GB,en;q=0.9'),
        ...(sent ? { Cookie: sent } : {}),
        ...(referer ? { Referer: referer } : {}),
      },
      signal: AbortSignal.timeout(30000),
    });
  };
  let upstream;
  try {
    upstream = await fetchPage(null);
    // A page that redirects to its own address can only do it again — unless
    // something about the request changes. Asked once more with a cookie of
    // ours, which is what a stuck cache keys on: measured, a site's nginx
    // served a cached 301 to itself to every visitor without cookies, and the
    // real page to anyone with one. Its first-time visitors loop for ever.
    if (redirectsToItself(upstream, target)) upstream = await fetchPage(CACHE_BYPASS_COOKIE);
  } catch (err) {
    sendFramePage(
      req,
      res,
      502,
      proxyErrorPage({
        url: target.href,
        reason:
          err.name === 'TimeoutError'
            ? 'the site took longer than 30 seconds to answer.'
            : 'the site could not be reached. It may be down, or refusing connections from this server.',
      })
    );
    return;
  }

  const first = (name) => String(req.headers[name] || '').split(',')[0].trim();
  const cookies = rescopedSetCookies(upstream.headers, {
    secureContext: canCarrySecureCookies(
      first('x-forwarded-proto') || req.protocol,
      first('x-forwarded-host') || req.headers.host
    ),
    ownCookies: [SESSION_COOKIE],
    path: reviewCookiePath(req.params.token),
  });
  if (cookies.length) res.setHeader('Set-Cookie', cookies);

  const location = upstream.status >= 300 && upstream.status < 400 && upstream.headers.get('location');
  if (location) {
    let next;
    try {
      next = new URL(location, target);
    } catch {
      next = null;
    }
    if (!next || !landedOnSameOrigin(review.url, next.href)) {
      sendFramePage(
        req,
        res,
        400,
        proxyErrorPage({ url: target.href, reason: 'this page redirects off the site being reviewed, so it cannot be shown here.' })
      );
      return;
    }
    // A redirect that never ends is a broken site, not ours to follow for
    // ever. Counted in the URL, since the browser is the one following them.
    if (hops >= MAX_PAGE_REDIRECTS) {
      sendFramePage(
        req,
        res,
        508,
        proxyErrorPage({
          url: target.href,
          reason:
            next.href === target.href
              ? 'the site keeps redirecting this page to itself, so no page ever arrives. It does the same in an ordinary browser — the site needs fixing.'
              : 'the site keeps redirecting, so no page ever arrives. It does the same in an ordinary browser — the site needs fixing.',
        })
      );
      return;
    }
    // Relative, for the reason proxyPrefix is below; the Referer a browser
    // keeps across a redirect is the page the chain started from.
    const q = new URLSearchParams({ u: next.href, n: String(hops + 1) });
    if (referer) q.set('r', referer);
    res.setHeader('Cache-Control', 'no-store');
    res.redirect(302, `${reviewCookiePath(req.params.token)}page?${q}`);
    return;
  }

  const type = upstream.headers.get('content-type') || '';
  if (!/^text\/html|application\/xhtml\+xml/i.test(type)) {
    // Only documents come through here. Everything a page loads resolves
    // against <base> and is fetched from the real site, so anything else
    // arriving means a link straight to a file — which the browser can have
    // from the source.
    res.redirect(302, target.href);
    return;
  }

  const html = await upstream.text().catch(() => '');

  // Served even when it routes in the browser — see looksClientRouted(), which
  // the Compare pane still refuses on. This route used to as well, but what
  // broke such a page here has since been dealt with: its history calls are
  // made safe, its own fetches come back through /xhr, its cookies persist,
  // and where the frame has no real storage it is given stand-ins. Measured on
  // a Next.js shop whose every category and product page had shown the notice.
  // Every link is followed as a full page load through the proxy, because the
  // navigation script takes the click before the framework's router sees it.
  const rewritten = rewriteHtml(html, {
    baseUrl: upstream.url,
    // Relative on purpose: whichever origin served this page keeps serving it,
    // so a click cannot move the frame back onto the app's own origin.
    proxyPrefix: `/api/review/${encodeURIComponent(req.params.token)}/page?u=`,
    fetchPrefix: `/api/review/${encodeURIComponent(req.params.token)}/xhr?u=`,
    standIns: { cookies: cookie, path: reviewCookiePath(req.params.token) },
    // The site with and without www., so a link from one to the other stays
    // in the proxy — see siteOrigins().
    siteOrigins: [...siteOrigins(review.url)],
    announce: true,
  });

  // Which page of the site this reviewer is on, as the host-mirroring proxy
  // records it — so switching to Comment opens it even if the frame's own
  // message is lost. Only a page actually served: a redirect hop is not one.
  if (looksLikeDocument(req)) rememberBrowsed(review.id, req.ip, `${target.pathname}${target.search}`);

  for (const [key, value] of Object.entries(stripHeaders(upstream.headers))) {
    res.setHeader(key, value);
  }
  res.status(upstream.status);
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  // Nothing about this response should be sniffed or framed by anyone else.
  res.setHeader('X-Content-Type-Options', 'nosniff');
  sandboxUnlessFramed(req, res);
  res.send(rewritten);
});

// The page above's own background requests — fetch, XHR, beacons — passed on to
// the reviewed site. networkScript() in lib/proxy.js points them here, because
// made straight from a document served by us they are cross-origin to the site,
// which answers with no CORS headers and the browser blocks them: a cookie
// banner's Accept and a currency picker were the measured casualties.
//
// This answers on the app's own hostname, which shapes every rule below:
//   * only background requests (Sec-Fetch-Dest: empty). Opened as a document,
//     the site's HTML would run as this app — and it is sandboxed regardless;
//   * this app's session cookie is never forwarded, and the site may not set
//     one of that name;
//   * the only origin reachable is the review's, as for the page itself.
const XHR_BODY_LIMIT = 10 * 1024 * 1024;

app.all('/api/review/:token/xhr', async (req, res) => {
  // Where there is no second origin the frame is sandboxed into an opaque one,
  // so its requests arrive cross-origin with `Origin: null`. Answered for that
  // origin only. With credentials, so the site's cookies — scoped to this
  // review's path — travel with them; ours cannot: the session cookie is
  // SameSite=Lax, which a sandboxed frame's request does not carry, and it is
  // stripped below regardless.
  const fromSandbox = req.headers.origin === 'null';
  if (fromSandbox) {
    res.setHeader('Access-Control-Allow-Origin', 'null');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
  }
  if (req.method === 'OPTIONS') {
    if (fromSandbox) {
      res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, POST, PUT, PATCH, DELETE');
      const asked = req.headers['access-control-request-headers'];
      if (asked) res.setHeader('Access-Control-Allow-Headers', String(asked));
      res.setHeader('Access-Control-Max-Age', '600');
    }
    res.status(204).end();
    return;
  }

  const dest = String(req.headers['sec-fetch-dest'] || '').toLowerCase();
  if (dest && dest !== 'empty') {
    res.status(400).json({ error: 'Only a page’s own background requests come through here' });
    return;
  }

  const review = resolveReviewToken(req, res);
  if (!review) return;

  let target;
  try {
    target = resolveTarget(review.url, req.query.u);
  } catch (err) {
    res.status(err instanceof InvalidTarget ? 400 : 500).json({ error: err.message });
    return;
  }

  // Buffered rather than streamed: a redirect is followed here, and a 307 has
  // to send the body again. A page's ajax body is small; anything bigger than
  // this is not something a review needs to send.
  let body;
  if (!['GET', 'HEAD'].includes(req.method)) {
    const chunks = [];
    let size = 0;
    try {
      for await (const chunk of req) {
        size += chunk.length;
        if (size > XHR_BODY_LIMIT) {
          res.status(413).json({ error: 'That request is too large to pass on' });
          return;
        }
        chunks.push(chunk);
      }
    } catch {
      res.status(400).json({ error: 'The request body could not be read' });
      return;
    }
    body = Buffer.concat(chunks);
  }

  const headers = upstreamRequestHeaders(req.headers, { host: target.host, userAgent: UA });
  const cookie = withoutCookies(headers.cookie, [SESSION_COOKIE]);
  if (cookie) headers.cookie = cookie;
  else delete headers.cookie;
  // jQuery marks its same-origin ajax with this — which, from the frame's point
  // of view, these now are — and plenty of site endpoints answer differently
  // without it. A browser would also have named the site as the origin of a
  // POST, and some sites check that before acting on one.
  if (req.headers['x-requested-with']) headers['x-requested-with'] = String(req.headers['x-requested-with']);
  if (body) headers.origin = target.origin;

  let upstream;
  try {
    upstream = await fetch(target.href, {
      method: req.method,
      headers,
      body,
      redirect: 'follow',
      signal: AbortSignal.timeout(30000),
    });
  } catch (err) {
    res.status(502).json({
      error: err.name === 'TimeoutError' ? 'The site took too long to answer' : `Could not reach the site: ${err.message}`,
    });
    return;
  }

  if (!landedOnSameOrigin(review.url, upstream.url)) {
    res.status(400).json({ error: 'That request redirected off the site being reviewed' });
    return;
  }

  const first = (name) => String(req.headers[name] || '').split(',')[0].trim();
  const secureContext = canCarrySecureCookies(
    first('x-forwarded-proto') || req.protocol,
    first('x-forwarded-host') || req.headers.host
  );
  for (const [k, v] of Object.entries(
    proxyResponseHeaders(upstream.headers, {
      secureContext,
      ownCookies: [SESSION_COOKIE],
      path: reviewCookiePath(req.params.token),
    })
  )) {
    // The site's CORS rules were for its own origin; ours are set above.
    if (k.toLowerCase().startsWith('access-control-')) continue;
    res.setHeader(k, v);
  }
  res.status(upstream.status);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  // Inert for a fetch; decisive if this is ever opened as a document anyway.
  res.setHeader('Content-Security-Policy', PROXIED_SANDBOX);
  res.end(req.method === 'HEAD' ? undefined : Buffer.from(await upstream.arrayBuffer()));
});

// A cookie the proxied page's own script set, made real. Where the frame is
// sandboxed, document.cookie is a stand-in that lives only as long as the page
// (see standInScript() in lib/proxy.js); it posts each write here, and the
// answer sets that cookie for real — rescoped to this review's path, like every
// other — so the next page through the proxy is sent it. A consent banner whose
// Accept is a script setting a cookie depends on exactly this.
//
// Nothing is fetched: the only effect is a Set-Cookie on the caller's own
// browser, under this review's path, and never with this app's session name.
const MAX_SCRIPT_COOKIE = 4096;

app.post('/api/review/:token/cookie', async (req, res) => {
  // Sent from the sandboxed frame, so cross-origin with `Origin: null` — and as
  // text/plain, which needs no preflight. Credentials, so the Set-Cookie sticks.
  if (req.headers.origin === 'null') {
    res.setHeader('Access-Control-Allow-Origin', 'null');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
  }
  const dest = String(req.headers['sec-fetch-dest'] || '').toLowerCase();
  if (dest && dest !== 'empty') {
    res.status(400).json({ error: 'Only a page’s own scripts set cookies through here' });
    return;
  }

  const review = resolveReviewToken(req, res);
  if (!review) return;

  let text = '';
  try {
    for await (const chunk of req) {
      text += chunk;
      if (text.length > MAX_SCRIPT_COOKIE) {
        res.status(413).json({ error: 'That cookie is too large' });
        return;
      }
    }
  } catch {
    res.status(400).json({ error: 'The cookie could not be read' });
    return;
  }

  // One cookie, as a script writes it: `name=value` and its attributes. A
  // script cannot make a cookie HttpOnly, so neither can this.
  const pair = text.split(';')[0];
  const name = pair.slice(0, pair.indexOf('=')).trim();
  if (!name || /[\s,;"\\]/.test(name) || /[\r\n]/.test(text) || name === SESSION_COOKIE) {
    res.status(400).json({ error: 'Not a cookie this page may set' });
    return;
  }

  const first = (h) => String(req.headers[h] || '').split(',')[0].trim();
  res.setHeader(
    'Set-Cookie',
    rescopeCookie(text.replace(/;\s*httponly\b/gi, ''), {
      secureContext: canCarrySecureCookies(
        first('x-forwarded-proto') || req.protocol,
        first('x-forwarded-host') || req.headers.host
      ),
      path: reviewCookiePath(req.params.token),
    })
  );
  res.setHeader('Cache-Control', 'no-store');
  res.status(204).end();
});

app.get('/api/review/:token/shot', (req, res) => {
  const review = resolveReviewToken(req, res);
  if (!review) return;

  // One image per width *and page*, so both the device switcher and commenting
  // on a page the reviewer browsed to have something to show. Each defaults to
  // where the review opens for a caller that doesn't say.
  const asked = String(req.query.device || '');
  const device = reviews.isDevice(asked) ? asked : primaryDevice(review);
  const path = req.query.path
    ? reviews.normalisePath(req.query.path)
    : reviews.entryPathOf(review.url);

  const shot = db.getReviewCaptureShot(review.id, device, path);
  if (!shot) {
    res.status(404).json({ error: 'No capture stored for this review at that width' });
    return;
  }
  // Read from the bytes rather than assumed: captures are stored as JPEG now,
  // and every one taken before that is a PNG that must keep working. No column
  // for it, because the file says so itself.
  //
  // Re-capturing replaces the image at the same URL, so the reviewer must not
  // be shown a stale one from cache after the page was refreshed.
  sendImage(res, shot, imageTypeOf(shot), 'private, no-cache');
});

app.post('/api/review/:token/comments', async (req, res) => {
  const review = resolveOpenReview(req, res);
  if (!review) return;

  const rate = reviews.checkCommentRate(`${review.id}:${req.ip}`);
  if (!rate.allowed) {
    res.setHeader('Retry-After', String(rate.retryAfterSec));
    res.status(429).json({ error: 'That is a lot of comments at once — try again shortly.' });
    return;
  }

  // Whose address this is, proved. Settled before anything is parsed, so a
  // caller who has not verified is refused without the server doing the work.
  //
  // The switch is read per request rather than cached: turning it off has to
  // unblock a reviewer who is sitting on the page right now, which is the
  // escape hatch when mail stops being delivered.
  const reviewer = reviewerFrom(req);
  if (reviewers.verificationRequired() && !reviewer) {
    needsVerification(res, 'Verify your email address before leaving feedback.');
    return;
  }

  // A verified browser that has since typed a *different* address is sent back
  // to verify that one, rather than having the proved address quietly written
  // in its place. Silently substituting would attribute this comment to someone
  // who never left it — which is the thing verifying was for.
  const claimed = String((req.body && req.body.authorEmail) || '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  if (reviewer && claimed && claimed !== reviewer.email) {
    needsVerification(res, 'Verify that address before commenting with it.');
    return;
  }

  let saved;
  let files = [];
  let mentioned = [];
  try {
    // A reply must belong to *this* review. Without the check, a guest holding
    // one link could thread their comment onto any other review's discussion.
    let parentId = parseInt(bodyStr(req, 'parentId'), 10);
    if (Number.isInteger(parentId)) {
      const parent = db.getReviewComment(parentId);
      if (!parent || parent.review_id !== review.id) parentId = null;
    } else {
      parentId = null;
    }

    // The height a pin is clamped against belongs to the page it was left on,
    // which is not always the page the review opened on.
    const on = bodyStr(req, 'path')
      ? reviews.normalisePath(bodyStr(req, 'path'))
      : reviews.entryPathOf(review.url);
    const shown = db.getReviewCapture(review.id, bodyStr(req, 'device') || primaryDevice(review), on);
    const c = reviews.normaliseComment(
      // The proved address wins over the typed one. They can only differ by
      // case or stray whitespace at this point — a genuinely different address
      // was refused above — and storing the form that was verified is what keeps
      // one person from reading as two in the thread.
      { ...req.body, parentId, ...(reviewer ? { authorEmail: reviewer.email } : {}) },
      {
        pageHeight: (shown && shown.page_height) || review.page_height,
        labels: db.listReviewLabels(review.site_id),
      }
    );
    // Decoded and re-encoded *before* the comment row exists, so a refused
    // image leaves nothing behind: the reviewer gets the reason, their text is
    // still in the box, and they can send it again without the picture. Doing
    // it the other way round would save the comment and then fail, which reads
    // as "my screenshot vanished". See lib/attachments.js for what is checked.
    const uploads = await attachments.normaliseUploads(req.body && req.body.attachments, {
      usedBytes: db.reviewFileBytes(review.id),
    });

    saved = db.addReviewComment(review.id, {
      ...c,
      ip: req.ip,
      // Read from the header rather than from the body: the browser sends it on
      // every request anyway, and a field the page fills in is a field a page
      // can be wrong about. Capped, because it is a header — see MAX_ENV's
      // neighbours in lib/reviews.js for what is done with it.
      userAgent: String(req.headers['user-agent'] || '').slice(0, 300) || null,
      // What was true when the comment was left, not what the setting says now.
      verifiedAt: reviewer ? new Date().toISOString() : null,
    });
    // After the comment, because the comment is the part that cannot be
    // reproduced by trying again — see db.addReviewCommentFiles.
    if (uploads.length) files = db.addReviewCommentFiles(saved.id, uploads);
    // Resolved against what this review actually offers, so an id the page
    // invented or remembered from another review reaches nobody. An id that no
    // longer resolves is dropped rather than refused — the list can change
    // between the page loading and the comment being sent, and losing a
    // mention is better than losing the feedback.
    mentioned = reviews.resolveMentions(req.body && req.body.mentions, mentionablePeople(review));
    if (mentioned.length) db.addReviewCommentMentions(saved.id, mentioned);
    if (reviewer) db.touchReviewerSession(reviewer.id);
  } catch (err) {
    reviewError(res, err);
    return;
  }

  res.status(201).json({
    comment: reviews.publicComment(saved, files.map(attachments.publicFile), mentioned),
  });

  // Mail the people this comment named. After answering, like the webhook
  // below and for the same reasons: the reviewer should not be made to wait on
  // an SMTP handshake, and a mail server that is down must not lose a comment
  // that is already saved.
  //
  // Sent one at a time and recorded per person, so three mentions where one
  // address bounces still tell the other two. The person who wrote the comment
  // is skipped — mentioning yourself is a way to make a note, not a request to
  // email yourself about it.
  for (const person of mentioned) {
    if (!person.email || person.email === saved.author_email) continue;
    sendMentionEmail({
      to: person.email,
      mentioner: saved.author_name,
      reviewTitle: review.title,
      body: saved.body,
      page: pageUrlOf(review, saved.path),
      link: reviews.shareUrl(originOf(req), review.token),
    })
      .then(() => db.markMentionNotified(saved.id, person.id))
      .catch(() => {});
  }

  // Told after answering: the reviewer should not wait on a webhook, and a
  // failed one must not lose a comment that is already saved. Whether to speak
  // up at all is the switch in the Alerts panel — a busy review can be a lot of
  // messages, and the panel already shows the count.
  if (notifyConfigured() && reviewCommentsNotify()) {
    const where = review.site_name ? `${review.site_name} — ` : '';
    sendRawNotification({
      title: `💬 ${where}${review.title}`,
      text: [
        `*${saved.author_name}* commented on the review “${review.title}”`,
        saved.label ? `Label: ${saved.label}` : null,
        '',
        saved.body.slice(0, 600),
        '',
        // The page it was left on, not just the review's own — a reviewer
        // browses the site, and "the header is wrong" means nothing without
        // knowing which page they were looking at.
        `Page: ${pageUrlOf(review, saved.path)}`,
        `Review: ${reviews.shareUrl(originOf(req), review.token)}`,
      ]
        .filter((l) => l !== null)
        .join('\n'),
    }).catch(() => {});
  }
});

// Resolving is open to guests on purpose: the person who raised a point is
// usually the one who can say it has been dealt with, and requiring an account
// to close your own comment is the kind of friction that gets a tool abandoned.
// Every change records the name it was made under.
app.post('/api/review/:token/comments/:id/status', (req, res) => {
  const review = resolveOpenReview(req, res);
  if (!review) return;

  // Held to the same bar as writing one. Resolving is a change to what everyone
  // else sees, and leaving it open to an unverified caller while the comment
  // beside it needs a code is a gate with a door next to it.
  if (reviewers.verificationRequired() && !reviewerFrom(req)) {
    needsVerification(res, 'Verify your email address before resolving comments.');
    return;
  }

  const comment = db.getReviewComment(parseInt(req.params.id, 10));
  if (!comment || comment.review_id !== review.id) {
    res.status(404).json({ error: 'Comment not found' });
    return;
  }
  const status = readCommentStatus(req, res);
  if (!status) return;

  const by = bodyStr(req, 'authorName').replace(/\s+/g, ' ').trim().slice(0, reviews.MAX_NAME);
  const updated = db.setReviewCommentStatus(comment.id, status, by || 'a reviewer');
  res.json({ comment: reviews.publicComment(updated) });
});

/* ---------------- Tagging and handing on ----------------
 *
 * Both of these change a comment somebody else wrote, which is why they sit
 * behind the same two gates as writing one: the review has to still be open,
 * and the caller has to have proved their address if that is switched on.
 *
 * They resolve the comment the same way the status route does, so a stray id
 * or one from a different review is a 404 rather than a write.
 */

// The comment this request is about, or null once it has answered for itself.
function commentOnReview(req, res, review) {
  const comment = db.getReviewComment(parseInt(req.params.id, 10));
  if (!comment || comment.review_id !== review.id) {
    res.status(404).json({ error: 'Comment not found' });
    return null;
  }
  return comment;
}

// Tagging after the fact, open to guests like resolving is. A reviewer picks a
// label in the moment before they press Comment, which is the moment they are
// least able to choose one — so being able to fix it afterwards is the point.
app.post('/api/review/:token/comments/:id/label', (req, res) => {
  const review = resolveOpenReview(req, res);
  if (!review) return;
  if (reviewers.verificationRequired() && !reviewerFrom(req)) {
    needsVerification(res, 'Verify your email address before tagging comments.');
    return;
  }
  const comment = commentOnReview(req, res, review);
  if (!comment) return;

  const label = readCommentLabel(req, review);
  if (label === false) {
    res.status(400).json({ error: 'That label is not offered on this review' });
    return;
  }
  res.json({ comment: reviews.publicComment(db.setReviewCommentLabel(comment.id, label)) });
});

// The whole review as a workbook — the artefact the live link is not.
//
// On the token rather than on /api/reviews/:id so one route serves both the
// button in the backoffice panel and the one on the review page itself; a
// guest page is never told its review's id, and inventing a second route to
// work around that would be two places to keep the gate right.
//
// Signed-in only. Not because the feedback is a secret from the people who
// wrote it — they can read all of it on the link — but because this file is a
// deliverable, and who sends a client a report is a decision for whoever owns
// the account, not for anybody holding a URL.
app.get('/api/review/:token/feedback.xlsx', async (req, res) => {
  const review = resolveReviewToken(req, res);
  if (!review) return;
  if (!readSession(req).user) {
    res.status(403).json({ error: 'Only signed-in users can export feedback' });
    return;
  }

  try {
    // Attachment bytes are loaded per comment rather than all at once: most
    // comments have none, and a review with sixty screenshots on it should not
    // put all sixty in memory before the first row is written.
    const byComment = new Map();
    for (const row of db.listReviewFiles(review.id)) {
      const list = byComment.get(row.comment_id);
      if (list) list.push(row);
      else byComment.set(row.comment_id, [row]);
    }

    const wb = await buildFeedbackWorkbook(review, db.listReviewComments(review.id), {
      shotFor: (device, path) =>
        db.getReviewCaptureShot(review.id, device || primaryDevice(review), path || '/'),
      filesFor: (commentId) =>
        (byComment.get(commentId) || [])
          .map((f) => db.getReviewFile(review.id, f.id))
          .filter(Boolean),
      // The page on the real site, never the proxy host — see pageUrlOf.
      pageUrl: (path) => pageUrlOf(review, path),
      shareUrl: reviews.shareUrl(originOf(req), review.token),
    });
    await sendWorkbook(res, wb, feedbackFilename(review));
  } catch (err) {
    res.status(500).json({ error: `Failed to build the export: ${err.message}` });
  }
});

// Adding to the vocabulary, from the `+` beside a comment's labels.
//
// Signed-in only, like assigning and for the same reason: a label is not this
// comment's property, it is the whole site's list, and every reviewer who
// comes afterwards is offered it. Letting whoever holds a link write to that
// turns a shared vocabulary into whatever the last person typed. Tagging with
// a label that already exists stays open to everyone — see the route above.
//
// Scoped to this review's site rather than taking a site id, because the guest
// payload deliberately does not carry one, and a route that accepted one would
// let a link for one site file labels against another.
app.post('/api/review/:token/labels', (req, res) => {
  const review = resolveOpenReview(req, res);
  if (!review) return;
  if (!readSession(req).user) {
    res.status(403).json({ error: 'Only signed-in users can create labels' });
    return;
  }

  let input;
  try {
    input = reviews.validateLabel(req.body);
  } catch (err) {
    reviewError(res, err);
    return;
  }

  const offered = db.listReviewLabels(review.site_id);
  const existing = reviews.labelNamed(offered, input.name);
  if (existing) {
    res.status(200).json({ label: existing, existed: true });
    return;
  }
  res.status(201).json({
    label: db.createReviewLabel({ siteId: review.site_id, ...input }),
  });
});

// Assigning is not. Everything else on this page is open to whoever holds the
// link, because it is their feedback — but the list of people work can be
// handed to is the staff roster, and a client holding a share link has no
// business either seeing it or writing to it. So this one asks for a session,
// which is also what stops the names being guessable through it.
app.post('/api/review/:token/comments/:id/assign', (req, res) => {
  const review = resolveOpenReview(req, res);
  if (!review) return;
  if (!readSession(req).user) {
    res.status(403).json({ error: 'Only signed-in users can assign comments' });
    return;
  }
  const comment = commentOnReview(req, res, review);
  if (!comment) return;

  const assignee = readCommentAssignee(req);
  if (assignee === false) {
    res.status(400).json({ error: 'No active user by that name' });
    return;
  }
  res.json({ comment: reviews.publicComment(db.setReviewCommentAssignee(comment.id, assignee)) });
});

// The count on the sidebar item, so an unopened comment doesn't sit unnoticed.
// Behind the same gate as the panel it badges — the grant middleware above — so
// nobody is told how much client feedback is waiting on a page they cannot open.
app.get('/api/reviews-open-count', (req, res) => {
  res.json({ count: db.countOpenReviewComments() });
});

db.openDb();

// Signing in is by email, so an account without one cannot sign in. Refuse to
// start rather than let that be discovered by the person it happens to.
//
// Only reachable on a database created before email was the credential: the
// migration in lib/db.js tightens the column as soon as every row has an
// address, and nothing since can write a row without one.
{
  const { missing, duplicates } = db.usersNeedingEmail();
  if (missing.length || duplicates.length) {
    console.error('\n  Cannot start: signing in is by email address, and this database is not ready for it.\n');
    if (missing.length) {
      console.error(`  ${missing.length} account(s) have no email address:`);
      for (const u of missing) {
        console.error(`    id ${String(u.id).padEnd(4)} ${u.username}${u.role === db.SUPERADMIN ? '  (super admin)' : ''}`);
      }
      console.error('');
    }
    if (duplicates.length) {
      console.error('  These addresses are used by more than one account, and each must be unique:');
      for (const d of duplicates) console.error(`    ${d.email}  —  ${d.usernames}`);
      console.error('');
    }
    console.error('  Fix them with:\n');
    console.error('    npm run set-emails\n');
    console.error('  Nothing has been changed. The database is exactly as it was.\n');
    process.exit(1);
  }
}
// Say something when a request fails.
//
// There was nothing here, and Express's own default handler answers an HTML page
// and writes nothing to the console — so any unexpected error reached the
// browser as a bare "HTTP 500" with no message on either side of the wire, and
// no way to find out what had actually gone wrong short of guessing.
//
// Declared after every route, because Express picks error handlers by arity and
// only considers the ones registered below the route that failed.
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, _next) => {
  console.error(`\n[error] ${req.method} ${req.originalUrl}\n`, err);
  if (res.headersSent) return;
  res.status(500).json({ error: err && err.message ? err.message : 'Unexpected server error' });
});

// An async route that rejects does not reach the handler above: Express 4 does
// not await handlers, so the rejection escapes to the process. Node's default
// since v15 is to treat that as fatal, which would take the whole API down
// mid-request and leave the front end proxying to nothing. Log it and stay up —
// the request it belonged to is already lost either way.
process.on('unhandledRejection', (reason) => {
  console.error('\n[unhandled rejection]\n', reason);
});
process.on('uncaughtException', (err) => {
  console.error('\n[uncaught exception]\n', err);
});

runner.startScheduler();

// Housekeeping: drop expired sessions and stale rate-limit buckets hourly.
const housekeeping = setInterval(() => {
  try {
    db.sweepSessions();
    db.sweepResetTokens();
    db.sweepReviewerIdentity();
    sweepRateLimit();
    reviews.sweepCommentRate();
    reviewers.sweepReviewerRates();
  } catch {
    /* never let a sweep failure kill the timer */
  }
}, 60 * 60 * 1000);
housekeeping.unref?.();

const server = app.listen(PORT, () => {
  // The address people open is the Next app's, not this one's.
  const web = process.env.WEB_PORT || 3000;
  console.log(`\n  Site Tester API:         http://localhost:${PORT}  (internal)`);
  console.log(`  Open the app at:         http://localhost:${web}`);
  if (db.countUsers() === 0) {
    console.log(`\n  No accounts yet — open the URL above to create the first one.`);
  }
  // Said at startup because the alternative is finding out from somebody who
  // cannot get in. `npm run reset-password` is the way round it either way.
  for (const warning of mailWarnings()) {
    console.log(`\n  Mail: ${warning}`);
  }
  if (!process.env.FORCE_SECURE_COOKIES && !process.env.TRUST_PROXY) {
    console.log(
      `\n  Note: serving over plain HTTP. If this is reachable beyond localhost,\n` +
        `  put HTTPS in front of it and start with TRUST_PROXY=1.`
    );
  }
  console.log('');
});

// Outlive the proxy's idea of the connection.
//
// Nothing talks to this server directly: Next proxies every /api call here over
// a pooled keep-alive connection, and Node retires an idle keep-alive socket
// after five seconds. A server that hangs up sooner than the client in front of
// it hands that client sockets it believes are still open, so the standing
// advice for Node behind any proxy is to make this side the patient one.
// headersTimeout has to exceed keepAliveTimeout in turn, or Node applies the
// shorter of the two to a connection it has just agreed to hold open.
//
// Honest note on why this is here: it was written while chasing a "socket hang
// up" on a 52-second /api/autocompare, and it did NOT turn out to explain it —
// a scaled-down reproduction of that race failed to reproduce anything, because
// Node's agent notices a closed socket and opens a fresh one. It is kept because
// it is correct practice behind a proxy, not because it fixed that bug. Do not
// read it as the cause of anything.
server.keepAliveTimeout = 76_000;
server.headersTimeout = 77_000;
