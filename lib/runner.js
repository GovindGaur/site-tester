// Run queue + scheduler for the multi-site backoffice.
//
// Runs are executed strictly one at a time. Each run drives a full Chromium
// browser, so running several concurrently would thrash CPU and memory and make
// every load-time measurement meaningless — the numbers only compare across
// sites if each run gets the machine to itself.
import { runTests } from './tester.js';
import { compareAgainstFigma, resolveFrameWidth, shrinkVisualForStorage } from './figmacompare.js';
import { figmaToken } from './figma.js';
import { designIssueList } from './designdoc.js';
import { atomicIssues, diffIssues, nextVersion, FIRST_VERSION } from './issues.js';
import {
  shouldNotify,
  sendNotification,
  isConfigured as notifyConfigured,
  dashboardUrl,
} from './notify.js';
import * as db from './db.js';

const MAX_LOG_LINES = 300; // live log kept in memory for the running site only

const queue = []; // [{ siteId, trigger }]
let current = null; // details of the run in flight, or null when idle
let draining = false;
let schedulerTimer = null;

/* ---------------- The browser is single-occupancy ----------------
 *
 * Runs are one at a time for the reason at the top of this file. A single-page
 * recheck (the Crawled Pages table's Reaudit button) drives its own browser and
 * has to obey the same rule, or it lands a second Chromium on the machine
 * mid-crawl and every load time the run records after that is inflated by it.
 *
 * The two directions are deliberately not symmetrical:
 *
 *   - A recheck while a run is in flight is refused. It is a button somebody
 *     just pressed, the message says why, and pressing it again in a minute
 *     costs nothing.
 *   - A run while a recheck is in flight waits for it instead of being refused.
 *     A refused run is a scheduled nightly that silently did not happen, and no
 *     recheck is worth that. The wait is one page load.
 */
let sideTask = null; // a promise while a non-run browser task holds the machine

/** Why a browser-driving side task cannot start right now, or null if it can. */
export function browserBusyReason() {
  if (current) return 'A run is in progress — page load times would not be comparable. Try again when it finishes.';
  if (sideTask) return 'Another page is being rechecked. Wait for it to finish.';
  return null;
}

/** Run `fn` with sole use of the machine's browser. Throws with `code` set when
 *  something else already holds it, so the caller can answer 409 rather than
 *  starting a second Chromium. */
export async function runExclusive(fn) {
  const reason = browserBusyReason();
  if (reason) throw Object.assign(new Error(reason), { code: 'BROWSER_BUSY' });

  let release;
  sideTask = new Promise((resolve) => {
    release = resolve;
  });
  try {
    return await fn();
  } finally {
    sideTask = null;
    release();
  }
}

/* ---------------- Queue ---------------- */

export function isActive(siteId) {
  return (current && current.siteId === siteId) || queue.some((q) => q.siteId === siteId);
}

// Queue a site for testing. Returns why it was refused, so the UI can say so
// rather than silently doing nothing.
export function enqueueSite(siteId, trigger = 'manual', { userId = null, bump = 'patch' } = {}) {
  const site = db.getSite(siteId);
  if (!site) return { ok: false, reason: 'Site not found' };
  if (!site.enabled) return { ok: false, reason: 'Site is paused' };
  if (isActive(siteId)) return { ok: false, reason: 'Already running or queued' };

  queue.push({ siteId, trigger, userId, bump });
  drain();
  return { ok: true, position: current ? queue.length : 0 };
}

// Take a site off the queue and stop its run if one is in flight. Returns whether there was one to stop.
export function stopSite(siteId, reason = 'Stopped') {
  for (let i = queue.length - 1; i >= 0; i--) {
    if (queue[i].siteId === siteId) queue.splice(i, 1);
  }
  if (!current || current.siteId !== siteId || current.abort.signal.aborted) return false;
  current.phase = 'Stopping';
  current.abort.abort(new Error(reason));
  return true;
}

export function runAll(trigger = 'manual', opts = {}) {
  const started = [];
  for (const site of db.listSites()) {
    if (enqueueSite(site.id, trigger, opts).ok) started.push(site.id);
  }
  return started;
}

// Snapshot for the dashboard to poll.
export function state() {
  return {
    running: current
      ? {
          runId: current.runId,
          siteId: current.siteId,
          name: current.name,
          url: current.url,
          trigger: current.trigger,
          version: current.version,
          startedAt: current.startedAt,
          pagesDone: current.pagesDone,
          phase: current.phase,
          log: current.log.slice(-40),
        }
      : null,
    queued: queue.map((q) => {
      const s = db.getSite(q.siteId);
      return { siteId: q.siteId, name: s ? s.name : '(deleted)', trigger: q.trigger };
    }),
  };
}

async function drain() {
  if (draining) return;
  draining = true;
  try {
    while (queue.length) {
      const job = queue.shift();
      await processOne(job).catch(() => {
        /* processOne records its own failures; never let one run stop the queue */
      });
    }
  } finally {
    draining = false;
  }
}

async function processOne({ siteId, trigger, userId, bump }) {
  const site = db.getSite(siteId);
  if (!site || !site.enabled) return; // deleted or paused while queued

  // Each run is a new version of the site. The baseline is the last run that
  // actually completed — a failed or interrupted run neither consumes a version
  // number nor becomes the thing the next run is compared against.
  const baseline = db.lastCompletedRun(site.id);
  const version = baseline ? nextVersion(baseline.version, bump) : FIRST_VERSION;

  const runId = db.startRun(site.id, trigger, { userId, version, bump });
  current = {
    runId,
    siteId: site.id,
    name: site.name,
    url: site.url,
    trigger,
    version,
    startedAt: new Date().toISOString(),
    pagesDone: 0,
    phase: 'Starting',
    log: [],
    abort: new AbortController(),
  };
  const { signal } = current.abort;

  try {
    // A recheck may be holding the browser. Waiting costs one page load and
    // keeps this run's timings clean; `current` is already set above, so no new
    // recheck can slip in while we wait.
    const inFlight = sideTask;
    if (inFlight) {
      current.phase = 'Waiting for a page recheck to finish';
      await inFlight;
      current.phase = 'Starting';
    }

    const results = await runTests({
      url: site.url,
      maxPages: site.max_pages,
      checkExternal: !!site.check_external,
      mode: site.mode || (site.single_page ? 'single' : 'full'),
      customTests: db.listAutoTestCases(site.id),
      checkA11y: !!site.check_a11y,
      checkSeo: !!site.check_seo,
      checkSsl: !!site.check_ssl,
      checkMobile: !!site.check_mobile,
      crawlTabs: site.crawl_tabs,
      emit: onEmit,
      signal,
    });
    signal.throwIfAborted();

    // A Design Match run carries its design comparison into the report. Done
    // here rather than inside runTests because it is not an audit of the page:
    // it is a second opinion about it, needing Figma's API and its own browser
    // pass, and the run is complete and recordable without it.
    //
    // Best-effort, like notifyIfNeeded below. Figma being down, a revoked token
    // or a frame drawn at 2x must not cost somebody the page findings that were
    // already gathered — the failure is stored as `{ error }`, which the Excel
    // renders as "Visual diff not run: …" on the sheet it would have filled.
    if ((site.mode || '') === 'page' && site.figma_url) {
      results.visual = await compareForRun(site, onEmit);
      const v = results.visual;
      // Compared means at least one section matched: a link that matched nothing examined nothing, and must not read as all fixed.
      if (v && !v.error && v.sections && v.sections.compared) {
        v.issues = designIssueList(v);
        results.checks = { ...(results.checks || {}), design: true };
        // Design Match is asked one question, so its findings decide the verdict.
        if (v.issues.length && results.summary) results.summary.overall = 'ISSUES FOUND';
      }
    }
    signal.throwIfAborted();

    // Record this version's issues, then work out what changed since the
    // previous version — what's new, and what this version fixed.
    const atoms = atomicIssues(results);
    // The baseline's own record of what it examined, so a category this run did
    // not check cannot be reported as repaired — and one the baseline did not
    // check cannot be reported as newly broken. See diffIssues().
    const diff = baseline
      ? diffIssues(db.getRunIssues(baseline.id), atoms, {
          prevChecks: db.getRunChecks(baseline.id),
          currChecks: results.checks || null,
        })
      : null;

    db.saveRunIssues(runId, atoms);
    // The same list the New / Fixed / Still open columns count, so the Issues column agrees with them.
    db.finishRun(runId, results, atoms.length, diff);

    await notifyIfNeeded(site, db.getRun(runId), diff, results);
  } catch (err) {
    if (signal.aborted) {
      db.failRun(runId, signal.reason.message);
      return;
    }
    const message = err && err.message ? err.message : String(err);
    db.failRun(runId, message);
    // A run that could not finish is exactly what somebody needs telling about,
    // so the alert goes out on this path too.
    await notifyIfNeeded(site, { ...db.getRun(runId), error: message }, null, null);
  } finally {
    current = null;
  }
}

/**
 * The design comparison for one Design Match run, or a recorded reason there is
 * none. Never throws: see the note at its call site.
 *
 * The width is resolved from the Figma frame first, exactly as the Compare
 * screen resolves it before asking — the page has to be opened at the width the
 * design was drawn at, or every measurement below is correct about the wrong
 * thing.
 *
 * The result is shrunk before it is returned, because this one goes into the
 * run's stored results rather than a memory cache. See shrinkVisualForStorage.
 */
async function compareForRun(site, emit) {
  const say = (level, msg) => emit('log', { level, msg });
  try {
    const token = figmaToken();
    if (!token) {
      // Named rather than generic: it is a setup step with a one-line fix, and
      // this is where somebody finds out it was never done.
      throw new Error('no Figma token is configured — set one in Settings');
    }
    say('info', 'Comparing this page against its Figma design...');
    const frame = await resolveFrameWidth({ figmaUrl: site.figma_url, token });
    const visual = await compareAgainstFigma({
      pageUrl: site.url,
      figmaUrl: site.figma_url,
      w: frame.captureWidth,
    });
    const stored = await shrinkVisualForStorage(visual);
    say('ok', `Design comparison done — ${(visual.mismatch * 100).toFixed(2)}% of pixels differ.`);
    // Said out loud, because it used to be said nowhere: height and gap can be
    // withheld for the whole page and the report simply printed a column of —.
    if (visual.sections && visual.sections.stackedReason) say('warn', visual.sections.stackedReason);
    if (visual.sections && visual.sections.pageCount && !visual.sections.compared) {
      say('warn', `No page section could be matched to the design, so nothing was compared. Check the Figma link points at the page's whole frame.`);
    }
    return stored;
  } catch (err) {
    const message = err && err.message ? err.message : String(err);
    say('warn', `Design comparison skipped: ${message}`);
    return { error: message, figmaUrl: site.figma_url, pageUrl: site.url };
  }
}

// Alerting is best-effort and deliberately last: the run is already recorded, so
// a webhook that is down or misconfigured cannot cost you the results.
async function notifyIfNeeded(site, run, diff, results) {
  try {
    if (!notifyConfigured()) return;
    const summaryish = { ...run, issueCount: run.issue_count ?? 0 };
    if (!shouldNotify(site.notify || 'off', summaryish, diff)) return;
    const out = await sendNotification({ site, run, diff, results, dashboardUrl: dashboardUrl() });
    if (current) {
      current.log.push({
        level: out.sent ? 'ok' : 'warn',
        msg: out.sent ? 'Notification sent' : `Notification not sent: ${out.error || out.skipped}`,
        at: Date.now(),
      });
    }
  } catch {
    /* never let alerting affect the run's recorded outcome */
  }
}

function onEmit(event, data) {
  if (!current) return;
  if (event === 'page') {
    current.pagesDone++;
    current.phase = 'Crawling';
  } else if (event === 'func') {
    current.phase = 'Functionality tests';
  } else if (event === 'log') {
    current.log.push({ level: data.level, msg: data.msg, at: Date.now() });
    if (current.log.length > MAX_LOG_LINES) current.log.splice(0, current.log.length - MAX_LOG_LINES);
  }
}

/* ---------------- Scheduler ---------------- */

// Daily/weekly schedules fire inside a chosen hour; the "time since last run"
// guard stops a site running repeatedly during that hour, and also means a
// server that was off at the scheduled time picks the run up when it next
// starts within the window.
export function isDue(site, now = new Date()) {
  if (!site.enabled || !site.schedule || site.schedule === 'off') return false;

  const last = site.last_started_at ? new Date(site.last_started_at) : null;
  const sinceMs = last ? now.getTime() - last.getTime() : Infinity;
  const HOUR = 3600 * 1000;

  if (site.schedule === 'hourly') return sinceMs >= 55 * 60 * 1000;

  if (now.getHours() !== site.schedule_hour) return false;
  if (site.schedule === 'daily') return sinceMs >= 23 * HOUR;
  if (site.schedule === 'weekly') {
    if (now.getDay() !== site.schedule_dow) return false;
    return sinceMs >= 6 * 24 * HOUR;
  }
  return false;
}

export function tick(now = new Date()) {
  const due = [];
  for (const site of db.listSites()) {
    if (isDue(site, now) && !isActive(site.id)) {
      if (enqueueSite(site.id, 'scheduled').ok) due.push(site.id);
    }
  }
  return due;
}

export function startScheduler({ intervalMs = 60000 } = {}) {
  if (schedulerTimer) return;
  schedulerTimer = setInterval(() => {
    try {
      tick();
    } catch {
      /* a bad row must never kill the timer */
    }
  }, intervalMs);
  schedulerTimer.unref?.(); // don't hold the process open on its own
}
