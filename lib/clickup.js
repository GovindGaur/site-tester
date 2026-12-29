// Filing an SEO check as a ClickUp task, from the button on the SEO tab.
//
// Deliberately manual. A run produces dozens of failing checks and pushing them
// all on every crawl would file the same ticket every week until somebody muted
// the list — the value of a tracker is that everything in it was put there on
// purpose. So this is a person clicking a row they have decided to act on, and
// nothing files itself.
//
// One task per *check*, not per page: "154 images don't have alt attributes" is
// one piece of work on one template, and 154 tasks would be 154 closes for a
// single fix. The pages go in the description, where they are the checklist for
// the one task rather than the subject of many.
//
// Where the token lives follows lib/figma.js exactly, and for the same reason
// written out there: a credential this app can replay does not belong in
// data.db, which is a file people copy and back up. The list id does — it is a
// destination, not a secret, and losing it to a backup costs nobody anything.
import * as db from './db.js';
import { tokenFile } from './tokenfile.js';

const API = 'https://api.clickup.com/api/v2';

// Long enough for ClickUp to answer on a bad day, short enough that the button
// does not spin forever. The click is synchronous to the person who made it.
const TIMEOUT_MS = 15000;

/* ---------------- Token ---------------- */

const store = tokenFile({
  envVar: 'CLICKUP_TOKEN',
  fileEnvVar: 'CLICKUP_TOKEN_FILE',
  defaultFile: 'clickup-token.txt',
  problem: clickupTokenProblem,
});

export const tokenFilePath = store.filePath;
export const clickupToken = store.token;
export const clickupTokenEditable = store.editable;
export const saveClickupToken = store.save;
export const clearClickupToken = store.clear;

export const CLICKUP_TOKEN_MISSING =
  'No ClickUp token is configured — a super admin can add one under Administration → Settings, ' +
  'or set CLICKUP_TOKEN in .env. Make one at ClickUp → avatar → Settings → ClickUp API.';

export function requireClickupToken() {
  const token = clickupToken();
  if (!token) throw new Error(CLICKUP_TOKEN_MISSING);
  return token;
}

/**
 * Whether a string could be a ClickUp personal token at all, said as the reason
 * it could not — or null when it looks like one.
 *
 * Same justification as figmaTokenProblem: saving is destructive and silent,
 * whatever arrives replaces a token that was working, and a `type=password`
 * field is exactly what a password manager fills in uninvited. The failure then
 * surfaces days later as a 401 that reads as "ClickUp revoked us".
 *
 * A ClickUp personal token is `pk_` followed by the user id and a secret, so
 * unlike Figma's two historical shapes there is one prefix to check and it is
 * worth checking — `pk_` is the single character-level fact that separates a
 * real token from a workspace id, an email, or a pasted URL.
 */
const MIN_TOKEN_LENGTH = 20;
export function clickupTokenProblem(value) {
  const token = String(value ?? '').trim();
  if (!token) return 'That is not a token — paste the value ClickUp showed you.';
  if (/\s/.test(token)) {
    return 'That has a space in it — paste the token on its own, with nothing around it.';
  }
  if (token.includes('@')) {
    return `"${token}" is an email address, not a ClickUp token. A token looks like pk_… — make one at ClickUp → avatar → Settings → ClickUp API.`;
  }
  if (!token.startsWith('pk_')) {
    return 'A ClickUp personal token starts with pk_ — that does not, so nothing has been changed. Check you copied the API token and not the workspace id.';
  }
  if (token.length < MIN_TOKEN_LENGTH) {
    return `That is only ${token.length} characters, which is too short for a ClickUp token. Nothing has been changed.`;
  }
  return null;
}

/* ---------------- Destination list ---------------- */

export const LIST_ID_KEY = 'clickup_list_id';

// Not a secret, so unlike the token this one does live in the database — and is
// settable from the panel without touching a file.
//
// Normalised on the way out as well as on the way in, so that a whole address
// pasted into .env works the same as one typed into the panel. Without it the
// environment is the one route by which an unusable value reaches ClickUp.
export const clickupListId = () =>
  normaliseListId(process.env.CLICKUP_LIST_ID || '') || db.getSetting(LIST_ID_KEY) || null;

export const clickupListEditable = () => !(process.env.CLICKUP_LIST_ID || '').trim();

/**
 * The single place a destination is decided, so that giving a site its own list
 * later is a change here and nowhere else. Today every site shares the one
 * configured list; the argument is taken now so that the callers already pass
 * what a per-site lookup would need.
 */
// eslint-disable-next-line no-unused-vars
export const listIdForSite = (site) => clickupListId();

export const CLICKUP_LIST_MISSING =
  'No ClickUp list is configured — a super admin can set one under Administration → Settings. ' +
  'Open the list in ClickUp and copy the number after /v/li/ in the address bar.';

/**
 * Pull a list id out of whatever somebody pasted, or null if there is not one
 * in there.
 *
 * Accepting the address as well as the bare number is not politeness, it is the
 * only thing that works: ClickUp shows no list id anywhere in its interface, so
 * the address bar is where everybody gets it from, and "copy this, then delete
 * most of it" is an instruction people reasonably ignore.
 *
 * Both spellings, because ClickUp issues both:
 *   /v/li/901219223507   the documented one
 *   /v/l/901219223507    what the current app produces
 *
 * `/v/l/` is checked with `li` allowed as an option rather than as a second
 * pattern, so the two cannot drift apart.
 */
export function normaliseListId(value) {
  const raw = String(value ?? '').trim();
  if (/^\d+$/.test(raw)) return raw;
  const found = /\/v\/li?\/(\d+)/.exec(raw);
  return found ? found[1] : null;
}

/**
 * What is wrong with what was pasted, or null if it is usable.
 *
 * The two wrong things people paste are both *nearly* right, and both look like
 * a list id to somebody who has not been told otherwise — so each gets its own
 * sentence rather than a shared "that is not a list id".
 */
export function clickupListProblem(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return 'That is empty — paste the list address from ClickUp, or its id.';
  if (normaliseListId(raw)) return null;

  // A folder, not a list. Folders hold lists, so this is one level too high —
  // and the id in it is a real ClickUp id, which is why the 404 it would cause
  // reads as "your list was deleted" rather than "that is the wrong thing".
  if (/\/v\/o\/f\//.test(raw)) {
    return 'That is a folder, not a list. Open the list inside it — a folder holds lists, and tasks are created in a list.';
  }
  if (/\/v\/o\/s\//.test(raw)) {
    return 'That is a space, not a list. Open the list you want tasks in and copy its address.';
  }

  // The newer view-slug address — app.clickup.com/…/v/l/kkpnn-10568 — which
  // identifies a *view* of a list and carries no list id at all. Nothing can be
  // extracted from it, so the only honest answer is to say where one does come
  // from.
  if (/\/v\/l\//.test(raw)) {
    return 'That address is a saved view and does not contain the list id. In the sidebar, right-click the list → Copy link, which gives an address with the number in it.';
  }
  if (/^https?:\/\//i.test(raw)) {
    return 'That is a ClickUp address, but not a list one. In the sidebar, right-click the list → Copy link.';
  }
  return 'A ClickUp list id is a number — that is not one. Right-click the list in the sidebar → Copy link and paste the whole address here.';
}

export function saveClickupListId(value) {
  if (!clickupListEditable()) {
    throw new Error(
      'CLICKUP_LIST_ID is set in the environment, which takes precedence — change it there and restart.'
    );
  }
  const problem = clickupListProblem(value);
  if (problem) throw new Error(problem);
  // The id, not what was pasted: a whole address saved verbatim would be sent to
  // ClickUp as a list id on the next click.
  db.setSetting(LIST_ID_KEY, normaliseListId(value));
}

/* ---------------- Which lists exist ----------------
 *
 * So that nobody has to find a list id at all.
 *
 * Asking for one was a mistake worth recording: ClickUp does not show a list id
 * anywhere in its interface, and the address bar does not reliably carry one
 * either — while you are looking at a list the address is usually a saved view
 * (/v/l/kkpnn-10568), and the obvious thing to copy instead is the folder
 * (/v/o/f/...), which is a different kind of object. Both were tried here, both
 * correctly refused, and the person still had no way to get the number. The
 * token is already configured by then, so the app can simply go and read the
 * lists itself. */

/**
 * Every list the token can see, grouped the way ClickUp's own sidebar groups
 * them.
 *
 * Costs about 2 calls per space plus one, against a 100-a-minute limit — fine
 * for a panel that opens occasionally, which is why there is no cache. A folder
 * response already carries its lists, so folders cost nothing extra.
 *
 * A space that cannot be read is skipped rather than failing the whole tree: a
 * workspace where one space is restricted should still offer the others.
 */
export async function fetchLists({ token = null, fetchImpl = fetch } = {}) {
  const auth = token || requireClickupToken();

  const get = async (p) => {
    const res = await fetchImpl(API + p, {
      headers: { Authorization: auth },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(await failureText(res));
    return res.json();
  };

  const out = [];
  const { teams } = await get('/team');
  for (const team of teams || []) {
    const { spaces } = await get(`/team/${team.id}/space`);
    for (const space of spaces || []) {
      try {
        // Lists sitting straight in the space, then the folders with theirs.
        const loose = await get(`/space/${space.id}/list`);
        for (const l of loose.lists || []) {
          out.push({ id: String(l.id), name: l.name, group: space.name });
        }
        const { folders } = await get(`/space/${space.id}/folder`);
        for (const f of folders || []) {
          for (const l of f.lists || []) {
            // Both names, because "List" is what ClickUp calls a folder's first
            // list and there are a dozen of them in a real workspace — the
            // folder is the only thing that tells them apart.
            out.push({ id: String(l.id), name: l.name, group: `${space.name} › ${f.name}` });
          }
        }
      } catch {
        // Unreadable space. The others are still worth offering.
      }
    }
  }
  return out;
}

/* ---------------- What a task says ---------------- */

/**
 * ClickUp's four priorities, against this app's three severities.
 *
 * Nothing maps to 1 (Urgent) on purpose. An automated tool that files Urgent
 * tickets is muted within a fortnight, and then the ones that really are urgent
 * are muted with it. Urgent is left for a person to set on the task once they
 * have decided it — which is a thing they can do, and this cannot.
 */
const PRIORITY = { critical: 2, warning: 3, notice: 4 };

/**
 * A ceiling on the *description*, not on the work.
 *
 * Every affected page is reported — the attached sheet carries all of them, and
 * that is the copy people filter and sort. This number only stops a rule that
 * fired on thousands of pages turning into a megabyte of task body that ClickUp
 * has to store and a person has to scroll past.
 *
 * Set high enough that in practice nothing hits it: the first version capped at
 * 50 and said "…and 90 more", which quietly withheld what somebody was expected
 * to act on.
 */
const MAX_URLS_INLINE = 1000;

const escapeParens = (u) => String(u).replace(/\)/g, '%29');

/**
 * What is wrong with this particular page, as the crawl recorded it.
 *
 * Worth carrying per page rather than relying on the rule's headline, because
 * it varies where the headline cannot: "Title is 63 characters" and "Title is 69
 * characters" are the same check and different work, and the person fixing them
 * needs the number.
 */
const pageDetail = (p) => (p && p.detail ? String(p.detail).replace(/\s+/g, ' ').trim() : '');

/**
 * The same finding, trimmed to stay on one readable line in the task body.
 *
 * Most findings are short — "Title is 63 characters" — and pass through
 * untouched. Four checks do not: the duplicate-title, duplicate-description,
 * duplicate-h1 and nofollow rules all name the other pages involved, which runs
 * to about 380 characters. Fifty of those is a wall nobody reads, and the link
 * at the start of the line is lost in it.
 *
 * Nothing is lost by cutting here: the sheet carries the finding in full, which
 * is the division this whole design rests on — the body is for scanning, the
 * sheet is for working through.
 */
const INLINE_DETAIL_CHARS = 140;
function shortDetail(p) {
  const full = pageDetail(p);
  if (full.length <= INLINE_DETAIL_CHARS) return full;
  // Cut at a word so the line does not end mid-URL.
  const cut = full.slice(0, INLINE_DETAIL_CHARS);
  const at = cut.lastIndexOf(' ');
  return (at > 60 ? cut.slice(0, at) : cut).trimEnd() + '… (full detail in the sheet)';
}

/**
 * Build the task ClickUp will be sent. Pure, so the wording is testable without
 * a network call — and so "what would this file?" can be answered without
 * filing it.
 *
 * The prose is lifted straight from lib/seorules.js rather than rewritten here.
 * That catalogue is already written for the person who has to fix the thing —
 * it is what the dashboard shows and what the client report prints — and a
 * second wording of the same advice is a second thing to keep true.
 */
export function taskForRule({ rule, site = null, run = null, sheetName = null }) {
  const siteName = (site && (site.name || site.url)) || null;
  const pages = Array.isArray(rule.pages) ? rule.pages : [];
  const shown = pages.slice(0, MAX_URLS_INLINE);
  const hidden = pages.length - shown.length;

  const lines = [];

  if (rule.why) lines.push(rule.why, '');
  if (rule.impact) lines.push(`**Impact:** ${rule.impact}`, '');
  if (rule.fix) lines.push('## How to fix', '', rule.fix, '');

  /**
   * The pages go in the sheet, not here — when there is a sheet.
   *
   * Listing them in both places was duplication, and the body was the worse of
   * the two copies: ClickUp's markdown has no tables, so URL and finding could
   * only share a line, and fifty of those buried the advice above them. The
   * sheet is sortable, filterable and can be worked down and handed back.
   *
   * The inline list survives only as the fallback below, for when no sheet could
   * be built. That path is not decoration — without it a failed spreadsheet
   * would produce a ticket naming a number of pages and identifying none of
   * them.
   */
  // "Affected pages" for all but two checks. A broken-link task lists dead
  // addresses on other people's servers rather than pages of this site, and a
  // heading that says pages sends whoever picks the ticket up looking for the
  // wrong thing. Defaulted rather than required, so a caller that knows nothing
  // about units still files a sensible ticket.
  const unit = (rule.unit && rule.unit.many) || 'pages';
  const unitOne = (rule.unit && rule.unit.one) || 'page';

  if (rule.count) {
    lines.push(`## Affected ${unit} (${rule.count})`, '');
    // Said once, here, where the count it qualifies is. It used to sit in the
    // footer as well, which put the same sentence twice on a short ticket.
    //
    // Worth stating outside the sheet's New column at all because it is the one
    // fact that decides urgency: a regression somebody shipped this week reads
    // differently from a backlog item that has been there for months.
    if (rule.newCount > 0) {
      lines.push(`${rule.newCount} of them are new since the previous version.`, '');
    }
    if (sheetName) {
      lines.push(
        `Every affected ${unitOne}, with the issue found on it, is listed in **${sheetName}** — attached to this task.`,
        ''
      );
    } else {
      for (const p of shown) {
        const url = p && p.url ? String(p.url) : '';
        if (!url) continue;
        const detail = shortDetail(p);
        const flag = p.state === 'new' ? ' **(new)**' : '';
        lines.push(`- [${url}](${escapeParens(url)})${detail ? ` — ${detail}` : ''}${flag}`);
      }
      if (hidden > 0) lines.push('', `…and ${hidden} more.`);
      lines.push('');
    }
  }

  // Provenance last, small, and factual. Somebody opening this ticket in three
  // weeks needs to know what produced it and which crawl it describes, because
  // the first question they will ask is whether it is still true.
  const origin = ['---', ''];
  origin.push(
    `Filed from Site Tester${siteName ? ` — ${siteName}` : ''}${run && run.version ? ` (version ${run.version})` : ''}.`
  );
  lines.push(...origin);

  return {
    // The site leads, because a list shared by several clients is the default
    // setup and "45 pages don't have meta descriptions" is unidentifiable on its
    // own in one.
    name: siteName ? `${siteName} — ${rule.headline}` : rule.headline,
    markdown_content: lines.join('\n').trim(),
    // Tags let a list be filtered back down to what this tool put in it, and by
    // area — "show me the Meta tags work" is the question somebody planning a
    // sprint actually asks.
    tags: ['site-tester', 'seo', String(rule.category || '').toLowerCase()].filter(Boolean),
    priority: PRIORITY[rule.severity] ?? 3,
  };
}

/* ---------------- The attached sheet ----------------
 *
 * The two-column view of the same pages, as a real spreadsheet.
 *
 * It exists because the task body cannot hold one: ClickUp's markdown has no
 * tables, so URL and issue can only share a line rather than a row. In a sheet
 * they are columns — sortable, filterable, and something an SEO person can work
 * down and hand back. */

// Only loaded when a sheet is actually built. exceljs is a heavyweight import,
// and most of this module's work — saving a token, reading the lists — has
// nothing to do with spreadsheets.
const excel = async () => (await import('exceljs')).default;

/** A filename that says what it is without being opened, and sorts by site. */
export function sheetFilename({ rule, site = null }) {
  const bits = [site && site.name ? site.name : 'site', rule.id, 'affected-pages'];
  return (
    bits
      .join('-')
      .toLowerCase()
      // Anything a filesystem or a download header would argue about.
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') + '.xlsx'
  );
}

/**
 * Every affected page as a row. All of them — this is the copy with no ceiling
 * on it, which is what lets the description carry one.
 *
 * Columns chosen so the sheet can be triaged rather than merely read: `New`
 * separates a regression from the backlog, and `Issue` carries the per-page
 * specifics the shared headline cannot.
 */
export async function buildIssueSheet({ rule, site = null, run = null }) {
  const ExcelJS = await excel();
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Site Tester';
  wb.created = new Date();

  // Named after the check rather than "Sheet1". Excel caps a tab name at 31
  // characters and rejects several punctuation marks outright.
  const tab = String(rule.id || 'Affected pages').replace(/[\\/?*[\]:]/g, '-').slice(0, 31);
  const ws = wb.addWorksheet(tab);

  ws.columns = [
    { header: 'URL', key: 'url', width: 72 },
    { header: 'Issue', key: 'issue', width: 56 },
    { header: 'New', key: 'isNew', width: 8 },
  ];

  const head = ws.getRow(1);
  head.font = { bold: true };
  head.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEEEEEE' } };
  // So the header stays put on a sheet of 150 rows, which is the point of
  // sending one at all.
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  ws.autoFilter = { from: 'A1', to: 'C1' };

  for (const p of Array.isArray(rule.pages) ? rule.pages : []) {
    const url = p && p.url ? String(p.url) : '';
    if (!url) continue;
    const row = ws.addRow({
      url,
      // Falls back to the rule's own name so the column is never blank — an
      // empty cell reads as "nothing wrong here", which is the opposite of true.
      issue: pageDetail(p) || rule.headline || '',
      isNew: p.state === 'new' ? 'Yes' : '',
    });
    // Clickable, because the whole point of the URL column is going there.
    row.getCell('url').value = { text: url, hyperlink: url };
    row.getCell('url').font = { color: { argb: 'FF0563C1' }, underline: true };
  }

  // A second tab for what the task body says in prose, so the sheet stands on
  // its own if it is forwarded without the ticket around it.
  const about = wb.addWorksheet('About');
  about.columns = [
    { header: 'Field', key: 'k', width: 22 },
    { header: 'Value', key: 'v', width: 90 },
  ];
  about.getRow(1).font = { bold: true };
  const rows = [
    ['Check', rule.headline || rule.id],
    ['Severity', rule.severity || ''],
    ['Area', rule.category || ''],
    // Counted in the check's own unit — see UNITS in lib/seorules.js. "12" under
    // a label saying pages, when it is twelve images across seven pages, is a
    // number somebody would plan around and be wrong.
    [
      'Affected',
      rule.count == null
        ? ''
        : `${rule.count} ${rule.count === 1 ? (rule.unit && rule.unit.one) || 'page' : (rule.unit && rule.unit.many) || 'pages'}`,
    ],
    ['New since last version', rule.newCount ?? ''],
    ['Site', (site && (site.name || site.url)) || ''],
    ['Version', (run && run.version) || ''],
    ['Why it matters', rule.why || ''],
    ['Impact', rule.impact || ''],
    ['How to fix', rule.fix || ''],
  ];
  for (const [k, v] of rows) about.addRow({ k, v });
  about.getColumn('v').alignment = { wrapText: true, vertical: 'top' };

  return Buffer.from(await wb.xlsx.writeBuffer());
}

/* ---------------- Calling ClickUp ---------------- */

/**
 * Turn a failed response into the sentence the button should show.
 *
 * Each of these sends somebody somewhere different — a wrong token to the
 * settings panel, a wrong list to ClickUp's address bar, a 429 to the kettle —
 * so they are not collapsed into "ClickUp said no".
 */
async function failureText(res) {
  let detail = '';
  try {
    const body = await res.json();
    detail = (body && (body.err || body.error || body.ECODE)) || '';
  } catch {
    // A non-JSON body from a proxy or a gateway. The status still tells us
    // enough to say something useful.
  }

  if (res.status === 401) {
    return 'ClickUp rejected the token. It may have been regenerated — a super admin can paste the new one under Administration → Settings.';
  }
  if (res.status === 403) {
    return 'That token cannot write to this list. Check the account it belongs to has access to the list in ClickUp.';
  }
  if (res.status === 404) {
    return `ClickUp has no list with that id. Open the list and copy the number after /v/li/ in the address bar.${detail ? ` (${detail})` : ''}`;
  }
  if (res.status === 429) {
    return 'ClickUp is rate limiting us — it allows 100 requests a minute. Wait a minute and try again.';
  }
  return `ClickUp refused the task (HTTP ${res.status})${detail ? `: ${detail}` : ''}`;
}

/**
 * Create one task. Returns { id, url }.
 *
 * `fetchImpl` is injectable so the tests can drive every branch above without a
 * network or a real workspace — the wording of a failure is the part most worth
 * pinning, because it is the part a person acts on.
 */
export async function createTask({ listId, task, token = null, fetchImpl = fetch }) {
  const auth = token || requireClickupToken();
  if (!listId) throw new Error(CLICKUP_LIST_MISSING);

  let res;
  try {
    res = await fetchImpl(`${API}/list/${encodeURIComponent(listId)}/task`, {
      method: 'POST',
      headers: { Authorization: auth, 'Content-Type': 'application/json' },
      body: JSON.stringify(task),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    // A timeout and a dead network read identically to a person staring at a
    // button, and both mean "we do not know whether the task was created".
    const why = err && err.name === 'TimeoutError' ? 'timed out' : 'could not be reached';
    throw new Error(`ClickUp ${why}. The task may or may not have been created — check the list before trying again.`);
  }

  if (!res.ok) throw new Error(await failureText(res));

  const body = await res.json();
  if (!body || !body.id) throw new Error('ClickUp accepted the task but did not say where it went.');
  return { id: String(body.id), url: body.url || null };
}

/**
 * Does this task still exist in ClickUp?
 *
 * Asked before forgetting a filing, and the reason is a real accident rather
 * than a hypothetical one: the undo on the SEO row was clicked by mistake on a
 * task that was perfectly alive, the app forgot the link, and the next click on
 * Send made a second copy of a ticket that already existed. Forgetting is only
 * safe when there is nothing left to forget.
 *
 * A 404 is the answer, not a failure — it means deleted, which is exactly the
 * case the undo was built for. Anything else that goes wrong returns `null` for
 * "could not tell", because refusing to answer and answering "it is gone" must
 * not look the same to the caller: one should block the undo, the other permits
 * it.
 */
export async function taskExists({ taskId, token = null, fetchImpl = fetch }) {
  const auth = token || requireClickupToken();
  try {
    const res = await fetchImpl(`${API}/task/${encodeURIComponent(taskId)}`, {
      headers: { Authorization: auth },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.status === 404) return false;
    if (res.ok) return true;
    return null;
  } catch {
    return null;
  }
}

/**
 * Attach a file to a task already created.
 *
 * multipart/form-data, and the Content-Type header is deliberately *not* set —
 * fetch generates it with the boundary, and setting it by hand produces a body
 * ClickUp cannot parse.
 *
 * Returns the attachment url, or null. A caller that ignores the return value is
 * behaving correctly: see the note at the call site in server.js about why a
 * failed attachment must not fail the send.
 */
export async function attachFile({ taskId, filename, buffer, token = null, fetchImpl = fetch }) {
  const auth = token || requireClickupToken();

  const form = new FormData();
  form.append('attachment', new Blob([buffer]), filename);

  let res;
  try {
    res = await fetchImpl(`${API}/task/${encodeURIComponent(taskId)}/attachment`, {
      method: 'POST',
      headers: { Authorization: auth },
      body: form,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new Error('The task was created, but the spreadsheet could not be uploaded — ClickUp could not be reached.');
  }

  if (!res.ok) throw new Error(`The task was created, but the spreadsheet was refused: ${await failureText(res)}`);

  const body = await res.json().catch(() => null);
  return body && body.url ? body.url : null;
}
