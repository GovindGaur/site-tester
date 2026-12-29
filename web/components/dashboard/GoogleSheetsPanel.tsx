'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { api, errorText, send } from '@/lib/api';
import { copyText, Field, SectionHeading } from './Field';
import { useToast } from '@/components/Toasts';
import type { GSheetsStatus } from '@/types';

export function GoogleSheetsPanel() {
  const toast = useToast();
  const [d, setD] = useState<GSheetsStatus | null>(null);
  const [error, setError] = useState('');
  const [folder, setFolder] = useState('');
  const [emails, setEmails] = useState('');
  const [as, setAs] = useState('');
  const [sheetIds, setSheetIds] = useState<Record<number, string>>({});
  const accountRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const data = await api<GSheetsStatus>('/api/gsheets/status');
      setD(data);
      setFolder(data.parentFolderId || '');
      setEmails((data.shareEmails || []).join(', '));
      setAs(data.impersonateUser || '');
      setSheetIds(Object.fromEntries((data.sites || []).map((s) => [s.id, s.gsheetId])));
    } catch (e) {
      setError(errorText(e));
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  if (error) return <div className="muted">Could not load Google settings: {error}</div>;
  if (!d) return <>Loading…</>;

  // Nothing works until the key is in place, so lead with the setup steps.
  if (!d.configured) {
    return (
      <div style={{ maxWidth: 760 }}>
        <p style={{ margin: '0 0 10px' }}>
          <b>Not connected yet.</b> One-time setup:
        </p>
        <ol style={{ margin: '0 0 14px', paddingLeft: 20, fontSize: 13, lineHeight: 1.9 }}>
          <li>
            Go to{' '}
            <a href="https://console.cloud.google.com/" target="_blank" rel="noopener">
              Google Cloud Console
            </a>{' '}
            and create a project.
          </li>
          <li>
            Enable the <b>Google Sheets API</b> and the <b>Google Drive API</b>.
          </li>
          <li>
            Create a <b>Service account</b>, then add a <b>JSON key</b> and download it.
          </li>
          <li>
            Save that file somewhere the server can read, e.g.{' '}
            <code>C:\laragon\www\site-tester\google-key.json</code>.
          </li>
          <li>
            In Google Drive create a folder for the reports, e.g. <b>Site Tester Reports</b>, and
            share it as <b>Editor</b> with the service account email in the key file (
            <code>client_email</code>).
          </li>
          <li>
            Open that folder and copy the id from its URL:{' '}
            <code>
              drive/folders/<b>THIS_PART</b>
            </code>
            .
          </li>
          <li>Restart the app with both values set:</li>
        </ol>
        <pre
          style={{
            background: 'var(--sunken)',
            border: '1px solid var(--line)',
            borderRadius: 8,
            padding: 12,
            fontSize: 12,
            overflow: 'auto',
          }}
        >
          {'set GOOGLE_SERVICE_ACCOUNT_KEY=C:\\laragon\\www\\site-tester\\google-key.json\n' +
            'set GOOGLE_DRIVE_PARENT_FOLDER_ID=THE_FOLDER_ID\n' +
            'npm start'}
        </pre>
        <p className="muted" style={{ fontSize: '12.5px', margin: '10px 0 0' }}>
          Keep the key file out of version control — anyone holding it can write to that Drive
          folder.
        </p>
      </div>
    );
  }

  async function saveSettings(e: React.FormEvent) {
    e.preventDefault();
    try {
      await send('/api/gsheets/settings', 'POST', {
        shareEmails: emails,
        parentFolderId: folder,
        impersonateUser: as,
      });
      toast('Saved.', true);
      await load();
    } catch (err) {
      toast(errorText(err));
    }
  }

  async function saveSheet(siteId: number) {
    const value = sheetIds[siteId] || '';
    try {
      await send('/api/sites/' + siteId + '/gsheet-target', 'POST', { spreadsheet: value });
      toast(value.trim() ? 'Sheet linked.' : 'Sheet link cleared.', true);
    } catch (err) {
      toast(errorText(err));
    }
  }

  return (
    <>
      <p style={{ margin: '0 0 6px' }}>
        <span className="pill pass">CONNECTED</span>
      </p>
      {/* Shown as a copyable field: hand-typing this address is how you end up
          sharing with ".co" instead of ".com" and getting a confusing 403. */}
      <label
        className="chk"
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'stretch',
          gap: 4,
          margin: '0 0 16px',
          maxWidth: 640,
        }}
      >
        Share your sheets and folders with this exact address
        <span style={{ display: 'flex', gap: 6 }}>
          <input
            type="text"
            id="gsAccount"
            ref={accountRef}
            readOnly
            value={d.serviceAccount || ''}
            style={{ flex: 1, fontFamily: 'var(--font-mono)', fontSize: '12.5px' }}
            onClick={(e) => e.currentTarget.select()}
          />
          <button
            type="button"
            id="gsCopy"
            className="sm"
            onClick={() => copyText(d.serviceAccount || '', accountRef.current, toast, 'Address')}
          >
            Copy
          </button>
        </span>
      </label>

      {d.parentFolderId ? (
        <p className="muted" style={{ fontSize: '12.5px', margin: '0 0 14px' }}>
          Reports go into{' '}
          <a
            href={'https://drive.google.com/drive/folders/' + d.parentFolderId}
            target="_blank"
            rel="noopener"
          >
            this Drive folder
          </a>
          , filed as <code>Site name / 2026-08 Aug / …</code>.
        </p>
      ) : (
        <p className="muted" style={{ fontSize: '12.5px', margin: '0 0 14px' }}>
          No parent folder set — sheets are created in the service account’s own Drive. Set{' '}
          <code>GOOGLE_DRIVE_PARENT_FOLDER_ID</code> to keep them somewhere you can browse.
        </p>
      )}

      <form id="gsForm" style={{ maxWidth: 640 }} onSubmit={saveSettings}>
        <Field
          id="gsFolder"
          label="Destination folder — paste the Drive link or its id"
          placeholder="https://drive.google.com/drive/folders/..."
          value={folder}
          onChange={setFolder}
        />
        <Field
          id="gsEmails"
          label="Share reports with (Editor access to each site folder)"
          placeholder="colleague@example.com, another@example.com"
          value={emails}
          onChange={setEmails}
        />
        <Field
          id="gsAs"
          label="Create sheets as this person (optional — Google Workspace only)"
          placeholder="you@yourdomain.com"
          value={as}
          onChange={setAs}
        />
        <button type="submit">Save</button>
      </form>

      <SectionHeading>Write into a sheet you own</SectionHeading>
      <p className="muted" style={{ fontSize: '12.5px', margin: '0 0 12px', maxWidth: 640 }}>
        A service account cannot create a spreadsheet (it has no Drive storage), but it can write
        into one of yours. Create a sheet, share it with the address above as <b>Editor</b>, and
        paste its link here. Each version is then added as a new tab and the link never changes.
      </p>
      <div id="gsSites" style={{ maxWidth: 640 }}>
        {(d.sites || []).map((st) => (
          <label
            className="chk"
            key={st.id}
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'stretch',
              gap: 4,
              marginBottom: 10,
            }}
          >
            {st.name}
            <span style={{ display: 'flex', gap: 6 }}>
              <input
                type="text"
                style={{ flex: 1 }}
                placeholder="https://docs.google.com/spreadsheets/d/..."
                value={sheetIds[st.id] ?? ''}
                onChange={(e) => setSheetIds((prev) => ({ ...prev, [st.id]: e.target.value }))}
              />
              <button type="button" className="sm" onClick={() => saveSheet(st.id)}>
                Save
              </button>
            </span>
          </label>
        ))}
      </div>
      <p className="muted" style={{ fontSize: '12.5px', margin: '14px 0 0', maxWidth: 640 }}>
        Shared people get <b>Editor</b> access to each site’s folder, so they can open every report
        for that site — including ones exported later. No notification email is sent.
        <br />
        <br />
        <b>A service account has no Drive storage of its own</b>, so it cannot own the sheets it
        creates. Either point the folder above at a <b>Shared Drive</b>, or fill in the last field so
        sheets are made in that person’s Drive instead (needs domain-wide delegation in the Google
        admin console).
      </p>
    </>
  );
}
