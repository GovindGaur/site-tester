// Verifies the Google Sheets connection one stage at a time, so a failure points
// at the exact thing to fix rather than a generic "export failed".
//
//   npm run check-google
//
// It creates a throwaway folder and spreadsheet, then deletes them again, so a
// successful run leaves your Drive exactly as it was.
import {
  loadCredentials, isConfigured, serviceAccountEmail, accessToken, api,
  keyFilePath, parentFolderId, impersonateUser,
  DRIVE_ROOT, DRIVE_FILES, SHEETS_API, ALL_DRIVES,
} from '../lib/gsheets.js';
import * as db from '../lib/db.js';

const KEY_ENV = 'GOOGLE_SERVICE_ACCOUNT_KEY';
const PARENT_ENV = 'GOOGLE_DRIVE_PARENT_FOLDER_ID';

let failed = false;
const ok = (msg, extra = '') => console.log(`  \u2713 ${msg}${extra ? '  ' + extra : ''}`);
const bad = (msg, fix) => {
  failed = true;
  console.log(`  \u2717 ${msg}`);
  if (fix) console.log(`\n    How to fix:\n    ${fix.split('\n').join('\n    ')}\n`);
};
const step = (n, title) => console.log(`\n[${n}] ${title}`);

// Turn Google's raw errors into the thing you actually need to change.
function explain(err) {
  const m = String(err && err.message);
  if (/has not been used in project|is disabled/i.test(m)) {
    return 'That API is not switched on yet. In Google Cloud Console open\n' +
      '"APIs & Services > Library", search for the API named in the message\n' +
      'above, and click Enable. It can take a minute to take effect.';
  }
  // Google phrases this as "Invalid grant: account not found", so match loosely.
  if (/account not found|invalid[_ ]grant/i.test(m)) {
    return 'Google does not recognise this service account. Usually one of:\n' +
      '  - the key file is from a different or deleted service account\n' +
      '  - the service account was removed in Google Cloud Console\n' +
      "  - this machine's clock is wrong (Windows Settings > Time & language,\n" +
      '    then "Sync now") — signed requests fail if the clock drifts';
  }
  if (/unauthorized_client|invalid_client/i.test(m)) {
    return 'The key is valid but not allowed to request these scopes.\n' +
      'Recreate the JSON key on the service account and try again.';
  }
  if (/File not found|notFound|404/i.test(m)) {
    return `The folder id in ${PARENT_ENV} is wrong, or the folder has not been\n` +
      'shared with the service account. Open the folder in Drive, click Share,\n' +
      'paste the service account email shown above, and choose Editor.';
  }
  // Google removed Drive storage from service accounts, so one that is sharing
  // and authenticating perfectly still cannot *own* a file. Folders are 0 bytes
  // and succeed, which makes this look like a permissions problem when it isn't.
  if (/storage quota has been exceeded/i.test(m)) {
    return 'This is a storage quota problem, not a sharing problem — the folder\n' +
      'sharing is already working. A service account has no Drive storage of its\n' +
      'own, so it cannot own the spreadsheet it creates. Pick one:\n\n' +
      '  A) Shared Drive (best if you have Google Workspace)\n' +
      '     Create a Shared Drive, add the service account address above as\n' +
      '     Content manager, and point GOOGLE_DRIVE_PARENT_FOLDER_ID at a folder\n' +
      '     inside it. Files there are owned by the Drive, not by the account.\n\n' +
      '  B) Act as you (Google Workspace, needs admin once)\n' +
      '     Admin console > Security > API controls > Domain-wide delegation,\n' +
      '     add the service account Client ID with these scopes:\n' +
      '       https://www.googleapis.com/auth/drive\n' +
      '       https://www.googleapis.com/auth/spreadsheets\n' +
      '     then set GOOGLE_IMPERSONATE_USER=you@yourdomain.com. Sheets are then\n' +
      '     created in your own Drive, using your quota.\n\n' +
      '  C) Personal Gmail with no Workspace\n' +
      '     Neither of the above is available. Tell me and I will switch the app\n' +
      '     to "Sign in with Google" instead of a service account.';
  }
  if (/insufficient|forbidden|403/i.test(m)) {
    return 'The service account can see the folder but cannot write to it.\n' +
      'Re-share it and make sure the role is Editor, not Viewer or Commenter.';
  }
  return m;
}

async function main() {
  console.log('\nGoogle Sheets connection check\n' + '='.repeat(46));

  // Settings are stored in the database, so open it before reading any of them.
  try { db.openDb(); } catch { /* a first run may have no database yet */ }

  /* 1 — credentials on disk */
  step(1, 'Service account key');
  const keyPath = keyFilePath();
  if (!keyPath && !process.env[KEY_ENV]) {
    bad('no service account key found',
      'Save the JSON key you downloaded from Google Cloud as:\n' +
      '  C:\\laragon\\www\\site-tester\\google-key.json\n' +
      'then run this again. No environment variable needed.');
    return;
  }
  let key;
  try {
    key = loadCredentials();
    if (!key) throw new Error('key did not load');
  } catch (err) {
    bad(err.message,
      'Make sure the path points at the JSON file you downloaded from\n' +
      'Google Cloud (the one containing "private_key" and "client_email").');
    return;
  }
  ok('key file read', keyPath || '(from environment)');
  ok('project', key.project_id || 'unknown');
  ok('service account', serviceAccountEmail());
  if (!isConfigured()) { bad('key loaded but looks incomplete'); return; }

  // Everything below talks to Google for real.
  /* 2 — token exchange */
  step(2, 'Signing in to Google');
  try {
    await accessToken();
    ok('access token obtained', '(auth and clock are fine)');
  } catch (err) {
    bad(`could not get a token: ${err.message}`, explain(err));
    return;
  }

  /* 2b — storage, checked before anything is created */
  const impersonating = impersonateUser();
  if (impersonating) ok('acting as', impersonating);
  try {
    const about = await api('GET', `${DRIVE_ROOT}/about?fields=storageQuota,user`);
    const limit = about.storageQuota && about.storageQuota.limit;
    const who = about.user && about.user.emailAddress;
    if (limit != null && Number(limit) === 0) {
      console.log(`  ! ${who} has no Drive storage of its own.`);
      console.log('    Folders will work but spreadsheets will not, unless the destination');
      console.log('    is a Shared Drive or GOOGLE_IMPERSONATE_USER is set. Continuing so');
      console.log('    the write test below can confirm which applies.');
    } else if (limit != null) {
      ok('storage available', `${(Number(limit) / 1e9).toFixed(0)} GB as ${who}`);
    }
  } catch {
    /* informational only — the write test is the real check */
  }

  /* 3 — parent folder */
  step(3, 'Destination folder');
  const parent = parentFolderId();
  if (!parent) {
    console.log('  ! No destination folder set — reports would go to the service');
    console.log('    account\'s own Drive, which you cannot browse. Strongly recommended:');
    console.log('    create a folder in your Drive, share it as Editor with the address');
    console.log('    above, and set its id.');
  } else {
    try {
      const f = await api(
        'GET',
        `${DRIVE_FILES}/${parent}?fields=id,name,mimeType&${ALL_DRIVES}`
      );
      if (f.mimeType !== 'application/vnd.google-apps.folder') {
        bad(`The destination id points at "${f.name}", which is not a folder`,
          'Copy the id from a folder URL: drive/folders/THIS_PART');
        return;
      }
      ok('folder found and readable', `"${f.name}"`);
    } catch (err) {
      bad(`cannot open that folder: ${err.message}`, explain(err));
      return;
    }
  }

  /* 4 — write access (the part that actually matters) */
  step(4, 'Creating a test folder and sheet');
  let folderId = null;
  let sheetId = null;
  try {
    const folder = await api(
      'POST',
      `${DRIVE_FILES}?${ALL_DRIVES}`,
      {
        name: '__site-tester-connection-test',
        mimeType: 'application/vnd.google-apps.folder',
        ...(parent ? { parents: [parent] } : {}),
      }
    );
    folderId = folder.id;
    ok('folder created');

    const sheet = await api(
      'POST',
      `${DRIVE_FILES}?${ALL_DRIVES}&fields=id,webViewLink`,
      {
        name: 'Site Tester connection test',
        mimeType: 'application/vnd.google-apps.spreadsheet',
        parents: [folderId],
      }
    );
    sheetId = sheet.id;
    ok('spreadsheet created', sheet.webViewLink || '');

    await api(
      'PUT',
      `${SHEETS_API}/${sheetId}/values/A1:B2?valueInputOption=RAW`,
      { values: [['Site Tester', 'connection test'], ['status', 'working']] }
    );
    ok('wrote cells into the sheet', '(Sheets API is enabled)');
  } catch (err) {
    bad(`write test failed: ${err.message}`, explain(err));
  }

  /* 5 — sharing */
  step(5, 'Sharing');
  let emails = [];
  try {
    emails = String(db.getSetting('google_share_emails') || '')
      .split(/[,\s;]+/).map((e) => e.trim()).filter(Boolean);
  } catch {
    /* no database yet is fine */
  }
  if (!emails.length) {
    console.log('  ! No colleagues configured yet. Add them under "Google Sheets"');
    console.log('    in the sidebar so each site folder is shared automatically.');
  } else if (folderId) {
    for (const email of emails) {
      try {
        await api(
          'POST',
          `${DRIVE_FILES}/${folderId}/permissions?${ALL_DRIVES}&sendNotificationEmail=false`,
          { type: 'user', role: 'writer', emailAddress: email }
        );
        ok(`shared with ${email}`);
      } catch (err) {
        bad(`could not share with ${email}: ${err.message}`,
          'Check the address is a real Google account. Personal Gmail works;\n' +
          'some Workspace domains block sharing with outside accounts.');
      }
    }
  }

  /* 5b — per-site target spreadsheets */
  step('5b', 'Sheets you own that sites write into');
  let sites = [];
  try {
    sites = db.listSites().filter((s) => s.gsheet_id);
  } catch {
    /* no database yet */
  }
  if (!sites.length) {
    console.log('  ! No site is pointed at a spreadsheet yet. That is the route that');
    console.log('    works without a Shared Drive: create a sheet, put it inside the');
    console.log('    shared folder above, and paste its link into the site\'s field.');
  } else {
    for (const s of sites) {
      try {
        const meta = await api(
          'GET',
          `${SHEETS_API}/${s.gsheet_id}?fields=properties(title),sheets(properties(title))`
        );
        ok(`${s.name} → "${meta.properties.title}"`, `${meta.sheets.length} tab(s)`);
      } catch (err) {
        // Distinguish "wrong id" from "cannot reach it", and check whether the
        // id actually belongs to a shortcut — a common and confusing mistake.
        let extra = '';
        try {
          const f = await api(
            'GET',
            `${DRIVE_FILES}/${s.gsheet_id}?fields=name,mimeType,shortcutDetails&${ALL_DRIVES}`
          );
          if (f.mimeType === 'application/vnd.google-apps.shortcut') {
            extra = `\n"${f.name}" is a shortcut, not the spreadsheet itself. A shortcut does not\n` +
              'carry access to what it points at. Use the real file instead.';
          }
        } catch {
          /* cannot see it at all — covered by the message below */
        }
        bad(`${s.name}: cannot open its spreadsheet`,
          (extra ||
            'The app cannot reach that spreadsheet. The most reliable fix is to move\n' +
            'the spreadsheet INTO the shared folder above — files inside it inherit\n' +
            'its access, so no per-file sharing is needed.\n\n' +
            'Alternatively share the sheet directly with, exactly:\n' +
            `  ${serviceAccountEmail()}\n` +
            'as Editor. Copy and paste it — a clipped ".co" instead of ".com" looks\n' +
            'correct in the Share dialog but grants nothing.') +
          `\n\n(${err.message})`);
      }
    }
  }

  /* 6 — tidy up */
  step(6, 'Cleaning up');
  for (const [id, what] of [[sheetId, 'test sheet'], [folderId, 'test folder']]) {
    if (!id) continue;
    try {
      await api('DELETE', `${DRIVE_FILES}/${id}?${ALL_DRIVES}`);
      ok(`deleted the ${what}`);
    } catch {
      console.log(`  ! Could not delete the ${what} — remove "__site-tester-connection-test" from Drive by hand.`);
    }
  }

  console.log('\n' + '='.repeat(46));
  console.log(failed
    ? '\nSomething needs fixing — see the steps marked \u2717 above.\n'
    : '\nAll good. Google Sheets export is ready to use.\n' +
      'Open the dashboard, expand a version and click "Google Sheet".\n');
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error('\nUnexpected error:', err.message, '\n');
  process.exit(1);
});
