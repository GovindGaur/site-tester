// Export a run to Google Sheets, filed into Drive as:
//
//   <parent folder>/ <site name> / 2026-08 Aug / Timeless v1.0.1 — 27 Aug 2026 14:32
//
// so each site keeps its own folder and each month its own subfolder. Sharing is
// applied to the *site* folder, not the individual sheets, so a colleague added
// once can open every report for that site — including future ones.
//
// No SDK: service-account auth is a signed JWT exchanged for an access token,
// and the rest is plain REST. node:crypto does the signing.
import { createSign } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectIssues, weightMB, vitalsCell } from './report.js';
import { SLOW_PAGE_MS, slowPageLabel } from './thresholds.js';
import * as db from './db.js';

const PROJECT_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

// Key files we look for in the project folder when no path is configured, so
// dropping the downloaded JSON next to the app is enough to get going.
const DEFAULT_KEY_FILES = ['google-key.json', 'service-account.json'];

// Settings live in the database (editable in the backoffice) and fall back to
// environment variables. Environment-only config meant every new terminal
// window lost it, which is a poor fit for a tool you start by hand.
function setting(dbKey, envKey) {
  try {
    const v = db.getSetting(dbKey);
    if (v) return v;
  } catch {
    /* database may not be open yet — fall through to the environment */
  }
  return process.env[envKey] || null;
}

export const parentFolderId = () => setting('google_parent_folder_id', 'GOOGLE_DRIVE_PARENT_FOLDER_ID');
export const impersonateUser = () => setting('google_impersonate_user', 'GOOGLE_IMPERSONATE_USER');

// Where the key actually came from, so the UI and checker can say so.
export function keyFilePath() {
  const configured = setting('google_key_path', 'GOOGLE_SERVICE_ACCOUNT_KEY');
  if (configured) return configured;
  for (const name of DEFAULT_KEY_FILES) {
    const candidate = path.join(PROJECT_DIR, name);
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

const SCOPES = [
  'https://www.googleapis.com/auth/drive',
  'https://www.googleapis.com/auth/spreadsheets',
].join(' ');

const FOLDER_MIME = 'application/vnd.google-apps.folder';
const SHEET_MIME = 'application/vnd.google-apps.spreadsheet';

// API roots. Written out once so a typo cannot make one call in a sequence go
// somewhere different from the rest. Exported because scripts/check-google.js
// exercises the same endpoints one at a time.
export const DRIVE_ROOT = 'https://www.googleapis.com/drive/v3';
export const DRIVE_FILES = `${DRIVE_ROOT}/files`;
export const SHEETS_API = 'https://sheets.googleapis.com/v4/spreadsheets';
// Every Drive write has to opt in to shared drives, or it silently only works
// on the service account's own My Drive.
export const ALL_DRIVES = 'supportsAllDrives=true';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/* ---------------- Credentials ---------------- */

let cachedKey = null;

// The key can be given as a path to the downloaded JSON, or as the JSON itself
// (handy for hosting platforms that only offer environment variables).
export function loadCredentials() {
  if (cachedKey) return cachedKey;

  const inline = process.env.GOOGLE_SERVICE_ACCOUNT_KEY;
  const source = inline && inline.trim().startsWith('{') ? null : keyFilePath();
  if (!inline && !source) return null;

  let json;
  try {
    json = source ? JSON.parse(fs.readFileSync(source, 'utf8')) : JSON.parse(inline);
  } catch (err) {
    throw new Error(`Could not read the service account key${source ? ` (${source})` : ''}: ${err.message}`);
  }
  if (!json.client_email || !json.private_key) {
    throw new Error('Service account key is missing client_email or private_key');
  }
  cachedKey = json;
  return cachedKey;
}

export function isConfigured() {
  try {
    return !!loadCredentials();
  } catch {
    return false;
  }
}

export function serviceAccountEmail() {
  try {
    const k = loadCredentials();
    return k ? k.client_email : null;
  } catch {
    return null;
  }
}

/* ---------------- Auth ---------------- */

let token = null; // { value, expiresAt }

const b64url = (b) => Buffer.from(b).toString('base64url');

function signJwt(claims, privateKey) {
  const head = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const body = b64url(JSON.stringify(claims));
  const signer = createSign('RSA-SHA256');
  signer.update(`${head}.${body}`);
  return `${head}.${body}.${b64url(signer.sign(privateKey))}`;
}

export async function accessToken() {
  if (token && token.expiresAt > Date.now() + 60_000) return token.value;

  const key = loadCredentials();
  if (!key) throw new Error('Google Sheets is not configured — set GOOGLE_SERVICE_ACCOUNT_KEY');

  const now = Math.floor(Date.now() / 1000);

  // A service account has no Drive storage of its own, so anything it creates
  // and owns is rejected with a quota error. Setting GOOGLE_IMPERSONATE_USER
  // (which needs domain-wide delegation, so Google Workspace) makes it act as
  // that person instead: files land in their Drive and use their quota.
  const subject = impersonateUser();

  const jwt = signJwt(
    {
      iss: key.client_email,
      scope: SCOPES,
      aud: 'https://oauth2.googleapis.com/token',
      iat: now,
      exp: now + 3600,
      ...(subject ? { sub: subject } : {}),
    },
    key.private_key
  );

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: jwt,
    }),
    signal: AbortSignal.timeout(30000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const detail = data.error_description || data.error || `HTTP ${res.status}`;
    throw new Error(`Google auth failed: ${detail}`);
  }
  token = { value: data.access_token, expiresAt: Date.now() + (data.expires_in || 3600) * 1000 };
  return token.value;
}

// Exported so the connection checker can exercise each Google call on its own.
export async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${await accessToken()}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(60000),
  });
  // DELETE returns an empty body on success, which is not valid JSON.
  const text = await res.text();
  const data = text ? JSON.parse(text) : {};
  if (!res.ok) {
    const e = data.error || {};
    throw new Error(`Google API ${res.status}: ${e.message || text.slice(0, 200)}`);
  }
  return data;
}

/* ---------------- Drive ---------------- */

const escapeQuery = (s) => String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");

// Find a folder by name under a parent, creating it only if it isn't there —
// so re-running a site in the same month reuses the same folder.
async function ensureFolder(name, parentId) {
  const clauses = [
    `mimeType = '${FOLDER_MIME}'`,
    'trashed = false',
    `name = '${escapeQuery(name)}'`,
    parentId ? `'${escapeQuery(parentId)}' in parents` : null,
  ].filter(Boolean);

  const q = encodeURIComponent(clauses.join(' and '));
  const found = await api(
    'GET',
    `${DRIVE_FILES}?q=${q}&fields=files(id)&pageSize=1&${ALL_DRIVES}&includeItemsFromAllDrives=true`
  );
  if (found.files && found.files.length) return found.files[0].id;

  const created = await api('POST', `${DRIVE_FILES}?${ALL_DRIVES}`, {
    name,
    mimeType: FOLDER_MIME,
    ...(parentId ? { parents: [parentId] } : {}),
  });
  return created.id;
}

async function createSpreadsheet(name, folderId) {
  return api('POST', `${DRIVE_FILES}?${ALL_DRIVES}&fields=id,webViewLink`, {
    name,
    mimeType: SHEET_MIME,
    ...(folderId ? { parents: [folderId] } : {}),
  });
}

// Grant access. Failures here are reported but must not lose the export — the
// sheet already exists and its link still works for whoever can reach it.
async function shareWith(fileId, emails) {
  const problems = [];
  for (const email of emails) {
    try {
      await api(
        'POST',
        `${DRIVE_FILES}/${fileId}/permissions?${ALL_DRIVES}&sendNotificationEmail=false`,
        { type: 'user', role: 'writer', emailAddress: email }
      );
    } catch (err) {
      problems.push(`${email}: ${err.message}`);
    }
  }
  return problems;
}

/* ---------------- Sheet content ---------------- */

const str = (v) => (v == null ? '' : String(v));

// When a run happened, as it appears in sheet and tab titles.
const runStamp = (run) =>
  new Date(run.started_at || Date.now()).toLocaleString('en-GB', {
    day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
  });

function buildTabs(run, site, results, manual) {
  const s = results.summary || {};
  const pages = results.pages || [];
  const funcs = results.functionality || [];
  const external = results.externalLinks || [];
  const issues = collectIssues(pages, funcs, external, (results.visual && results.visual.issues) || []);

  const tabs = [];

  tabs.push({
    title: 'Summary',
    rows: [
      ['Metric', 'Value'],
      ['Site', site.name],
      ['URL', results.startUrl || site.url],
      ['Version', run.version || ''],
      ['Run at', run.started_at ? new Date(run.started_at).toLocaleString() : ''],
      ['Mode', site.mode || 'full'],
      ['Overall result', s.overall || ''],
      ['Pages checked', s.pagesChecked ?? 0],
      ['Failed pages', s.failedPages ?? 0],
      [`Slow pages (${slowPageLabel()})`, s.slowPages ?? 0],
      ['Average load (ms)', s.avgLoadMs ?? 0],
      ['Broken images', s.brokenImages ?? 0],
      ['JS errors', s.jsErrors ?? 0],
      ['External broken links', s.externalBroken ?? 0],
      ['Functionality passed', s.funcPass ?? 0],
      ['Functionality failed', s.funcFail ?? 0],
      ['Functionality skipped', s.funcSkip ?? 0],
      ['Issues found', issues.length],
      ['Fixed since previous version', run.fixed_issues ?? ''],
      ['New since previous version', run.new_issues ?? ''],
      // Only meaningful when the category ran; a blank reads correctly as
      // "not checked" rather than as a clean result.
      ...(s.a11yIssues != null ? [['Accessibility issues (serious/critical)', s.a11yIssues]] : []),
      ...(s.seoIssues != null ? [['SEO findings', s.seoIssues]] : []),
      ...(s.lcpMs != null ? [['Worst LCP (ms)', s.lcpMs]] : []),
      ...(s.cls != null ? [['Worst CLS', s.cls]] : []),
      ...(s.mobileOverflow != null ? [['Mobile pages scrolling sideways', s.mobileOverflow]] : []),
      ...(results.tls ? [['Certificate', results.tls.detail]] : []),
    ],
  });

  if (issues.length) {
    tabs.push({
      title: 'Issues',
      rows: [['#', 'Type', 'Page / URL', 'Description']].concat(
        issues.map((i, n) => [n + 1, str(i.type), str(i.url), str(i.desc)])
      ),
    });
  }

  tabs.push({
    title: 'Functionality',
    rows: [['Test', 'Source', 'Status', 'Detail']].concat(
      funcs.map((f) => [
        str(f.name),
        f.custom ? 'Your test case' : 'Built-in',
        str(f.status).toUpperCase(),
        str(f.detail),
      ])
    ),
  });

  tabs.push({
    title: 'Pages',
    rows: [
      ['Status', 'OK', 'Load (ms)', 'TTFB (ms)', 'LCP', 'CLS', 'Requests', 'Weight (MB)', 'URL', 'Title', 'Broken images', 'JS errors', 'A11y', 'SEO', 'Error'],
    ].concat(
      pages.map((p) => {
        const perf = p.perf || {};
        const t = perf.timing || {};
        return [
          p.error ? 'ERR' : str(p.status ?? '?'),
          p.ok ? 'Yes' : 'No',
          p.loadMs ?? 0,
          t.ttfb ?? '',
          vitalsCell(p.vitals, 'lcp'),
          vitalsCell(p.vitals, 'cls'),
          perf.requestCount ?? '',
          weightMB(perf),
          str(p.url),
          str(p.title),
          p.brokenImages?.length ?? 0,
          p.jsErrors?.length ?? 0,
          p.a11y ? p.a11y.length : '',
          p.seo ? p.seo.length : '',
          str(p.error),
        ];
      })
    ),
  });

  // One tab per new category, added only when that category ran.
  const a11yRows = pages.flatMap((p) => (p.a11y || []).map((v) => ({ page: p.url || '', ...v })));
  if (pages.some((p) => p.a11y != null)) {
    tabs.push({
      title: 'Accessibility',
      rows: [['Impact', 'Rule', 'Page', 'Element', 'What is wrong', 'Reference']].concat(
        a11yRows.length
          ? a11yRows.map((v) => [str(v.impact).toUpperCase(), str(v.id), str(v.page), str(v.target), str(v.help), str(v.helpUrl)])
          : [['NONE', '—', '', '', 'No serious or critical WCAG A/AA violations found', '']]
      ),
    });
  }

  if (pages.some((p) => p.seo != null)) {
    tabs.push({
      title: 'SEO',
      rows: [['Page', 'Title', 'Meta description', 'H1 count', 'Findings']].concat(
        pages
          .filter((p) => p.seo != null)
          .map((p) => {
            const meta = p.seoMeta || {};
            return [
              str(p.url),
              str(meta.title),
              meta.description == null ? '(none)' : str(meta.description),
              meta.h1Count ?? '',
              (p.seo || []).map((f) => `• ${f.detail}`).join('\n') || 'No issues found',
            ];
          })
      ),
    });
  }

  if ((results.mobile || []).length) {
    tabs.push({
      title: 'Mobile',
      rows: [['Page', 'Load (ms)', 'Sideways scroll', 'Widest element', 'Viewport tag', 'LCP', 'CLS', 'Small tap targets']].concat(
        results.mobile.map((m) => [
          str(m.url),
          m.loadMs ?? '',
          m.error ? 'ERR' : m.overflowPx > 0 ? `${m.overflowPx}px` : 'none',
          m.widest ? `${m.widest.selector} (${m.widest.width}px)` : '',
          m.hasViewportMeta === false ? 'MISSING' : 'yes',
          vitalsCell(m.vitals, 'lcp'),
          vitalsCell(m.vitals, 'cls'),
          (m.tapTargetsTooSmall || []).map((t) => `${t.label} (${t.w}×${t.h})`).join('\n') || 'all at least 24×24',
        ])
      ),
    });
  }

  const slow = pages.filter((p) => (p.loadMs ?? 0) > SLOW_PAGE_MS);
  if (slow.length) {
    tabs.push({
      title: 'Slow Pages',
      rows: [['URL', 'Load (ms)', 'TTFB (ms)', 'Requests', 'Weight (MB)']].concat(
        slow
          .sort((a, b) => (b.loadMs ?? 0) - (a.loadMs ?? 0))
          .map((p) => {
            const perf = p.perf || {};
            const t = perf.timing || {};
            return [str(p.url), p.loadMs ?? 0, t.ttfb ?? '', perf.requestCount ?? '', weightMB(perf)];
          })
      ),
    });
  }

  if (manual && manual.length) {
    tabs.push({
      title: 'Manual Test Cases',
      rows: [['#', 'Test case', 'Steps', 'Expected result', 'Result', 'Note', 'Checked by']].concat(
        manual.map((m, n) => [
          n + 1,
          str(m.title),
          str(m.steps),
          str(m.expected),
          str(m.status || 'not checked').toUpperCase(),
          str(m.note),
          str(m.marked_by),
        ])
      ),
    });
  }

  if (external.length) {
    tabs.push({
      title: 'External Links',
      rows: [['OK', 'Status', 'URL']].concat(
        external.map((l) => [l.ok ? 'Yes' : 'No', str(l.status ?? 'ERR'), str(l.url)])
      ),
    });
  }

  return tabs;
}

/* ---------------- Export ---------------- */

export function monthFolderName(date) {
  const d = new Date(date);
  // Chronological when sorted by name, and still readable at a glance.
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')} ${MONTHS[d.getMonth()]}`;
}

// Flatten the per-tab tables into one sheet, each table under a heading, so a
// whole version fits in a single tab. Returns the rows plus the indices that
// should be bolded (section headings and column headers).
function flattenTabs(tabs, heading) {
  const rows = [];
  const boldRows = [];
  const titleRows = [];

  titleRows.push(rows.length);
  rows.push([heading]);
  rows.push([]);

  for (const t of tabs) {
    titleRows.push(rows.length);
    rows.push([t.title.toUpperCase()]);
    boldRows.push(rows.length);
    rows.push(t.rows[0]);
    for (const r of t.rows.slice(1)) rows.push(r);
    rows.push([]);
  }
  return { rows, boldRows, titleRows };
}

// Append this version as a new tab in a spreadsheet you already own.
async function appendVersionTab({ spreadsheetId, run, site, results, manual }) {
  let meta;
  try {
    meta = await api(
      'GET',
      `${SHEETS_API}/${spreadsheetId}?fields=sheets(properties(title)),spreadsheetUrl`
    );
  } catch (err) {
    // 403/404 here nearly always means the sheet was shared with a slightly
    // wrong address — the tail of a service account address is easy to clip.
    if (/403|404|permission|not found/i.test(err.message)) {
      throw new Error(
        `Cannot open that spreadsheet. Open it in Google Sheets, click Share, and check the ` +
          `address is exactly "${serviceAccountEmail()}" with Editor access — ` +
          `note it ends in .com, and check there is no typo in the middle. ` +
          `Sharing a shortcut to the sheet does not work; share the sheet itself. (${err.message})`
      );
    }
    throw err;
  }
  const taken = new Set(meta.sheets.map((s) => s.properties.title));

  const when = new Date(run.started_at || Date.now()).toLocaleDateString('en-GB', {
    day: '2-digit', month: 'short',
  });
  let title = `v${run.version || '?'} — ${when}`;
  // Sheet titles must be unique; a re-export of the same version gets a suffix.
  for (let n = 2; taken.has(title); n++) title = `v${run.version || '?'} — ${when} (${n})`;

  const tabs = buildTabs(run, site, results, manual);
  const { rows, boldRows, titleRows } = flattenTabs(
    tabs,
    `${site.name} — v${run.version || '?'}  (${runStamp(run)})`
  );

  const added = await api('POST', `${SHEETS_API}/${spreadsheetId}:batchUpdate`, {
    requests: [{ addSheet: { properties: { title, index: 0, gridProperties: { frozenRowCount: 1 } } } }],
  });
  const sheetId = added.replies[0].addSheet.properties.sheetId;

  await api(
    'PUT',
    `${SHEETS_API}/${spreadsheetId}/values/${encodeURIComponent(`'${title}'!A1`)}` +
      '?valueInputOption=RAW',
    { values: rows }
  );

  const bold = (r, extra = {}) => ({
    repeatCell: {
      range: { sheetId, startRowIndex: r, endRowIndex: r + 1 },
      cell: { userEnteredFormat: { textFormat: { bold: true, ...extra } } },
      fields: 'userEnteredFormat(textFormat)',
    },
  });
  // Size every column the flattened sheet actually uses — the widest table
  // decides, so adding a tab with more columns can't leave them unsized.
  const widest = rows.reduce((n, r) => Math.max(n, r.length), 0);
  await api('POST', `${SHEETS_API}/${spreadsheetId}:batchUpdate`, {
    requests: [
      ...titleRows.map((r) => bold(r, { fontSize: 12 })),
      ...boldRows.map((r) => bold(r)),
      { autoResizeDimensions: { dimensions: { sheetId, dimension: 'COLUMNS', startIndex: 0, endIndex: Math.max(widest, 1) } } },
    ],
  });

  return {
    url: `${meta.spreadsheetUrl || `https://docs.google.com/spreadsheets/d/${spreadsheetId}`}#gid=${sheetId}`,
    spreadsheetId,
    tabTitle: title,
    tabs: tabs.map((t) => t.title),
    appended: true,
    shareProblems: [],
  };
}

export async function exportRunToSheets({ run, site, results, manual, shareEmails = [] }) {
  if (!isConfigured()) {
    throw new Error(
      'Google Sheets is not set up yet — add a service account key (see the Google Sheets panel in the sidebar).'
    );
  }

  // Preferred route: append to a spreadsheet you already own. This avoids
  // creating a file the service account would have to own, which it cannot do.
  if (site.gsheet_id) {
    return appendVersionTab({ spreadsheetId: site.gsheet_id, run, site, results, manual });
  }

  const rootId = parentFolderId();
  const siteFolderId = await ensureFolder(site.name, rootId);
  const monthFolderId = await ensureFolder(monthFolderName(run.started_at || Date.now()), siteFolderId);

  const title = `${site.name}${run.version ? ' v' + run.version : ''} — ${runStamp(run)}`;

  const file = await createSpreadsheet(title, monthFolderId);
  const tabs = buildTabs(run, site, results, manual);

  // Add every tab, then drop the default one the new file came with.
  const meta = await api('GET', `${SHEETS_API}/${file.id}?fields=sheets(properties(sheetId,title))`);
  const defaultSheetId = meta.sheets[0].properties.sheetId;

  await api('POST', `${SHEETS_API}/${file.id}:batchUpdate`, {
    requests: tabs.map((t, i) => ({
      addSheet: { properties: { title: t.title, index: i, gridProperties: { frozenRowCount: 1 } } },
    })),
  });
  await api('POST', `${SHEETS_API}/${file.id}:batchUpdate`, {
    requests: [{ deleteSheet: { sheetId: defaultSheetId } }],
  });

  await api('POST', `${SHEETS_API}/${file.id}/values:batchUpdate`, {
    valueInputOption: 'RAW',
    data: tabs.map((t) => ({ range: `'${t.title}'!A1`, values: t.rows })),
  });

  // Bold header row and size the columns to their content.
  const after = await api('GET', `${SHEETS_API}/${file.id}?fields=sheets(properties(sheetId,title))`);
  const idByTitle = Object.fromEntries(after.sheets.map((s) => [s.properties.title, s.properties.sheetId]));
  await api('POST', `${SHEETS_API}/${file.id}:batchUpdate`, {
    requests: tabs.flatMap((t) => {
      const id = idByTitle[t.title];
      if (id == null) return [];
      return [
        {
          repeatCell: {
            range: { sheetId: id, startRowIndex: 0, endRowIndex: 1 },
            cell: {
              userEnteredFormat: {
                textFormat: { bold: true, foregroundColor: { red: 1, green: 1, blue: 1 } },
                backgroundColor: { red: 0.227, green: 0.063, blue: 0.29 }, // brand purple
              },
            },
            fields: 'userEnteredFormat(textFormat,backgroundColor)',
          },
        },
        {
          autoResizeDimensions: {
            dimensions: { sheetId: id, dimension: 'COLUMNS', startIndex: 0, endIndex: (t.rows[0] || []).length },
          },
        },
      ];
    }),
  });

  // Access is granted on the site folder so it covers past and future reports.
  const shareProblems = shareEmails.length ? await shareWith(siteFolderId, shareEmails) : [];

  return {
    url: file.webViewLink || `https://docs.google.com/spreadsheets/d/${file.id}`,
    spreadsheetId: file.id,
    folderUrl: `https://drive.google.com/drive/folders/${siteFolderId}`,
    tabs: tabs.map((t) => t.title),
    shareProblems,
  };
}
