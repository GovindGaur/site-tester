// Outbound alerts when a run finds something. Without this, a scheduled run
// records a regression and tells nobody until somebody opens the dashboard.
//
// Delivery is by webhook rather than email: a webhook reaches a team channel,
// and nobody wants an email per broken image (see lib/mailer.js). One URL covers Slack,
// Microsoft Teams, Discord and Google Chat, which all accept a JSON POST; the
// payload shape is picked from the URL so there is nothing to configure.
import * as db from './db.js';
import { WARN_DAYS } from './tls.js';

export const WEBHOOK_KEY = 'notify_webhook_url';
export const NOTIFY_MODES = ['off', 'new', 'always'];

export const webhookUrl = () => db.getSetting(WEBHOOK_KEY) || process.env.NOTIFY_WEBHOOK_URL || null;
export const isConfigured = () => !!webhookUrl();

// Where an alert should point people. Configured in the backoffice, falling
// back to the environment — the app cannot work it out for itself, because a
// webhook is read somewhere the request that triggered the run never reached.
export const DASHBOARD_URL_KEY = 'dashboard_url';
export const dashboardUrl = () =>
  db.getSetting(DASHBOARD_URL_KEY) || process.env.DASHBOARD_URL || null;

// Whether a new review comment posts to the webhook. Separate from the per-site
// run alerts above, because it is a different kind of message: a run alert says
// a check failed, a comment alert says a person wrote something. Wanting one is
// no reason to want the other.
//
// Stored as a string because that is all the settings table holds. Absent means
// on — the default when this switch did not exist yet, so adding it changes
// nothing for anyone who had comments arriving already.
export const REVIEW_NOTIFY_KEY = 'notify_review_comments';

export const reviewCommentsNotify = () => db.getSetting(REVIEW_NOTIFY_KEY, 'on') !== 'off';

export const setReviewCommentsNotify = (on) =>
  db.setSetting(REVIEW_NOTIFY_KEY, on ? 'on' : 'off');

/**
 * Should this run produce an alert?
 * Exported separately from the sending so the decision is testable without a
 * network call — and so "why did/didn't I get a message?" has one answer.
 *
 * @param mode  the site's `notify` column: off | new | always
 * @param run   { status, overall } as recorded
 * @param diff  from lib/issues.js, or null on a site's first run
 */
export function shouldNotify(mode, run, diff) {
  if (!NOTIFY_MODES.includes(mode) || mode === 'off') return false;
  if (mode === 'always') return true;

  // mode === 'new': only speak up when this version made things worse, or the
  // run could not complete at all. A first run has no baseline, so anything it
  // finds counts as new.
  if (run.status === 'error') return true;
  if (!diff) return (run.issueCount ?? 0) > 0;
  return diff.added.length > 0;
}

/* ---------------- Message construction ---------------- */

const line = (label, value) => `${label}: ${value}`;

// Plain text, because every target renders it and none of them render another's
// rich format. Kept short enough to read in a notification popup.
export function buildMessage({ site, run, diff, results, dashboardUrl }) {
  const s = (results && results.summary) || {};
  const version = run.version ? `v${run.version}` : 'new run';

  if (run.status === 'error') {
    return {
      title: `❌ ${site.name} — run failed`,
      text: [
        `*${site.name}* ${version} could not complete.`,
        line('Error', run.error || 'unknown'),
        line('URL', site.url),
        dashboardUrl ? line('Dashboard', dashboardUrl) : null,
      ].filter(Boolean).join('\n'),
    };
  }

  const added = diff ? diff.added.length : (run.issueCount ?? 0);
  const fixed = diff ? diff.fixed.length : 0;
  const ongoing = diff ? diff.ongoing.length : 0;
  const clean = added === 0 && ongoing === 0;

  const icon = added > 0 ? '🔴' : clean ? '✅' : '🟠';
  const headline = added > 0
    ? `${added} new issue${added === 1 ? '' : 's'}`
    : clean
      ? 'all clear'
      : `${ongoing} issue${ongoing === 1 ? '' : 's'} still open`;

  const parts = [
    `*${site.name}* ${version} — ${headline}`,
    line('Result', s.overall || run.overall || '—'),
    line('Pages', s.pagesChecked ?? '—'),
  ];
  if (diff) parts.push(line('Changes', `+${added} new / -${fixed} fixed / ${ongoing} still open`));
  if (s.funcFail) parts.push(line('Failed tests', s.funcFail));
  if (s.a11yIssues) parts.push(line('Accessibility', `${s.a11yIssues} serious/critical`));
  if (s.seoIssues) parts.push(line('SEO', `${s.seoIssues} finding(s)`));
  if (s.lcpMs) parts.push(line('LCP', `${s.lcpMs}ms`));
  if (s.sslDaysLeft != null && s.sslDaysLeft <= WARN_DAYS) {
    parts.push(line('Certificate', `expires in ${s.sslDaysLeft} day(s)`));
  }

  // The specific new problems, which is what makes an alert actionable rather
  // than just a nudge to go and look. The detail matters: five findings of the
  // same type on the same page are five different elements, and listing only
  // "Accessibility — /" five times says nothing.
  if (diff && diff.added.length) {
    const sample = diff.added.slice(0, 5).map((i) => {
      const detail = (i.detail || '').replace(/\s+/g, ' ').trim();
      return `• ${i.type}${detail ? `: ${detail.slice(0, 110)}` : ''}${i.url ? ` (${i.url})` : ''}`;
    });
    parts.push('', 'New this version:', ...sample);
    if (diff.added.length > sample.length) parts.push(`…and ${diff.added.length - sample.length} more`);
  }

  parts.push('', line('URL', site.url));
  if (dashboardUrl) parts.push(line('Dashboard', dashboardUrl));

  return { title: `${icon} ${site.name} — ${headline}`, text: parts.join('\n') };
}

// Each service wants its message under a different key. Detected from the URL so
// there is no "which platform?" setting to get wrong.
export function payloadFor(url, { title, text }) {
  const u = String(url);
  if (/hooks\.slack\.com/i.test(u)) return { text: `${title}\n${text}` };
  if (/discord(app)?\.com\/api\/webhooks/i.test(u)) {
    // Discord rejects anything over 2000 characters outright.
    return { content: `${title}\n${text}`.slice(0, 1900) };
  }
  if (/office\.com|office365\.com|outlook\.com|logic\.azure\.com/i.test(u)) {
    // Teams reads plain "text" and renders a subset of Markdown.
    return { title, text: text.replace(/\n/g, '\n\n') };
  }
  if (/chat\.googleapis\.com/i.test(u)) return { text: `${title}\n${text}` };
  // Unknown endpoint: send everything, so a custom receiver can pick what it
  // wants rather than getting a shape guessed for somebody else.
  return { title, text, message: `${title}\n${text}` };
}

/* ---------------- Delivery ---------------- */

/**
 * Post the alert. Never throws: a run that found problems must still be
 * recorded even if the notification cannot be delivered.
 * @returns {Promise<{sent:boolean, skipped?:string, status?:number, error?:string}>}
 */
export async function sendNotification({ site, run, diff, results, dashboardUrl, url = webhookUrl() }) {
  if (!url) return { sent: false, skipped: 'no webhook configured' };
  return deliver(url, buildMessage({ site, run, diff, results, dashboardUrl }));
}

/**
 * Post an alert whose text the caller has already written — used by review
 * comments, which are somebody's prose and not a run summary. Shares the
 * per-service payload shaping and the never-throws contract above.
 */
export async function sendRawNotification({ title, text, url = webhookUrl() }) {
  if (!url) return { sent: false, skipped: 'no webhook configured' };
  return deliver(url, { title, text });
}

async function deliver(url, message) {
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payloadFor(url, message)),
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      return { sent: false, status: res.status, error: body.slice(0, 200) || `HTTP ${res.status}` };
    }
    return { sent: true, status: res.status };
  } catch (err) {
    return { sent: false, error: err.name === 'TimeoutError' ? 'webhook timed out' : err.message };
  }
}
