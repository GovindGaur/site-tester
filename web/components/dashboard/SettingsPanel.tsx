'use client';

// Administration → Settings. The credentials this install holds on behalf of
// everybody: the mail server that sends password reset links, the Figma token
// the Compare screen reads designs with, and the ClickUp token the SEO tab files
// tasks with. The URL reset links are built from is deliberately not offered
// here; see the note further down and appUrl() in lib/mailer.js.
//
// Super admin only, and deliberately not switchable off or grantable — see the
// nav item in components/shell/nav.ts. Somebody who can change where reset email
// comes from can redirect every reset link, and somebody who can hide this panel
// can leave the install unable to send one at all.

import { useCallback, useEffect, useRef, useState } from 'react';
import { api, errorText, send } from '@/lib/api';
import { figmaTokenLabel, figmaTokenPlaceholder, figmaTokenSavedMessage } from '@/lib/figmaToken';
import { timeAgo } from '@/lib/format';
import { AdminPasswordInput } from './AdminPasswordInput';
import { FIELD_SURFACE } from './Field';
import { Panel } from './Panel';
import { useToast } from '@/components/Toasts';
import type {
  ClickupState,
  FigmaTokenCheck,
  MailDiagnosis,
  MailField,
  MailProbe,
  MailSettings,
  MailStatus,
} from '@/types';

const BLANK: MailSettings = { host: '', port: '', secure: '', user: '', from: '', appUrl: '' };

// A button that reads as a link inside a sentence.
//
// Tailwind utilities rather than a class in dashboard.css: that file is wrapped
// in `@layer legacy` and styles bare `button` as the solid lime primary, so a
// plain className here would come out as a full-size accent button mid-paragraph.
// Utilities sit in a later layer and win outright — see styles/tailwind.css.
// `[font:inherit]` keeps the surrounding paragraph's type rather than the 13px
// semibold the legacy rule sets.
const LINK_BUTTON =
  '[font:inherit] w-auto cursor-pointer border-0 bg-transparent p-0 shadow-none ' +
  'text-[var(--accent2)] underline underline-offset-2 hover:bg-transparent hover:text-[var(--accent)]';

// The one provider this install actually uses, so the two fields nobody
// remembers can be filled in with a click. A row of four sat here — Microsoft
// 365, SendGrid and Mailgun as well — and was cut: offering setups nobody here
// will pick is three more things to read past on the way to the two boxes that
// matter. Anything else is typed in by hand, which is what the placeholders and
// the hints below are for.
const GMAIL = {
  host: 'smtp.gmail.com',
  port: '587',
  note: 'Use an App Password, not your account password — the account needs 2-step verification first.',
};

// What each probe outcome means, in a table cell. Short, because it sits beside
// the address — the verdict above the table is where the explaining happens.
const PROBE_OUTCOME: Record<MailProbe['outcome'], string> = {
  answered: 'Answered',
  silent: 'Connected, never greeted',
  unexpected: 'Answered oddly',
  timeout: 'Timed out — nothing came back',
  refused: 'Refused',
  unreachable: 'Network unreachable',
  'tls-failed': 'Encryption failed',
  error: 'Failed',
};

/** The server's connection check, as a verdict and one row per address and port. */
function MailDiagnosisResult({ result }: { result: MailDiagnosis }) {
  return (
    <div className="mt-3 max-w-[760px] rounded-md border border-[var(--line)] p-3 text-[12.5px]">
      <p className="m-0 font-semibold">
        <span className={`pill ${result.verdict.ok ? 'pass' : 'issues'}`}>
          {result.verdict.ok ? 'Reachable' : 'Not reachable'}
        </span>{' '}
        {result.verdict.headline}
      </p>
      <p className="muted mx-0 mb-2 mt-1.5">{result.verdict.detail}</p>
      {result.probes.length ? (
        <table className="w-full border-collapse text-left">
          <thead>
            <tr className="muted">
              <th className="py-1 pr-3 font-semibold">Address</th>
              <th className="py-1 pr-3 font-semibold">Port</th>
              <th className="py-1 pr-3 font-semibold">Result</th>
              <th className="py-1 font-semibold">Time</th>
            </tr>
          </thead>
          <tbody>
            {result.probes.map((p) => (
              <tr key={`${p.address}-${p.port}`} className="border-t border-[var(--line)]">
                <td className="py-1 pr-3">
                  <code>{p.address}</code> <span className="muted">IPv{p.family}</span>
                </td>
                <td className="py-1 pr-3">{p.port}</td>
                <td className="py-1 pr-3" title={p.detail}>
                  {PROBE_OUTCOME[p.outcome]}
                </td>
                <td className="py-1">{(p.ms / 1000).toFixed(1)}s</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      <p className="muted mb-0 mt-2 text-[11.5px]">
        Run from this server{result.railway ? ' on Railway' : ''}, not from your browser. No sign-in
        details were sent.
      </p>
    </div>
  );
}

/** A labelled input that can be locked by an environment variable. */
function SettingField({
  id,
  label,
  hint,
  placeholder,
  value,
  onChange,
  pinned,
  type = 'text',
  width,
}: {
  id: string;
  label: string;
  hint?: string;
  placeholder: string;
  value: string;
  onChange: (v: string) => void;
  pinned: boolean;
  type?: string;
  width?: number;
}) {
  return (
    // `fieldset` is not decoration: shell.css reaches the label and note styles
    // through `.fieldset > .fieldset-label`, so without it these labels render
    // as plain body text instead of the app's uppercase micro-label, and the
    // note is indistinguishable from the label it qualifies.
    <div className="fieldset" style={{ marginBottom: 12, maxWidth: width ?? 520, gap: 4 }}>
      {/* The `{' '}` is load-bearing: JSX drops the newline between a text line
          and the expression under it, so without one the label and the note run
          together as "Passworda password is stored". */}
      <label className="fieldset-label" htmlFor={id}>
        {label}{' '}
        {pinned ? <span className="fieldset-note">set in the environment</span> : null}
      </label>
      <input
        type={type}
        id={id}
        placeholder={placeholder}
        value={value}
        disabled={pinned}
        autoComplete="off"
        onChange={(e) => onChange(e.target.value)}
        style={{ width: '100%', padding: '9px 11px', ...FIELD_SURFACE, opacity: pinned ? 0.6 : 1 }}
      />
      {hint ? (
        <p className="muted" style={{ fontSize: '12px', margin: '4px 0 0' }}>
          {hint}
        </p>
      ) : null}
    </div>
  );
}

/* ---------------- Figma token ----------------
 *
 * This sat on the Compare bar, beside the share link and the page URL. It is a
 * server-wide credential rather than a per-run input — one token, read from a
 * file on every request, used by whoever runs a comparison — so it belongs with
 * the other credential this install holds on everybody's behalf, not in the row
 * of boxes you fill in each time you compare something.
 *
 * Compare still *reports* it: a screen that cannot work says so before a
 * minute-long run rather than after one. It just has nowhere to type it now.
 *
 * Its own card, and outside the mail <form>. Both for the same reason: it is a
 * different credential, saved to a different endpoint the moment you leave the
 * field. Inside the form, Enter would submit the SMTP settings from a box that
 * has nothing to do with them; inside the same card, a "Save settings" button
 * that does not apply to it sits directly above it.
 */

// The part nobody guesses: the token is behind the account menu rather than the
// file menu, it needs a scope choosing, and Figma shows it exactly once. All
// three are the kind of thing you only find out by getting it wrong.
function FigmaTokenHelp() {
  return (
    <p className="muted" style={{ fontSize: '12px', margin: '4px 0 0' }}>
      Make one at <code>figma.com/settings</code> (the avatar menu → Settings, not the file menu) →{' '}
      <b>Security</b> → <b>Personal access tokens</b>. <i>File content → Read-only</i> is all this
      needs, and Figma shows the token once, so copy it straight away. Written to{' '}
      <code>figma-token.txt</code> beside the app — never to the database, and never sent back to a
      browser. Used on the next request, so no restart.
    </p>
  );
}

function FigmaTokenSection() {
  const toast = useToast();
  // What the server is configured with, asked once when the panel opens. The
  // value itself never comes back — only whether there is one and whether Figma
  // accepts it.
  const [state, setState] = useState<FigmaTokenCheck | null>(null);
  // What is being typed, which is write-only: posted on blur and cleared, so it
  // never holds a token between edits.
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let live = true;
    api<FigmaTokenCheck>('/api/figmatoken')
      .then((r) => live && setState(r))
      // The request itself failed, so we know nothing about the token — not that
      // there isn't one. `configured: false` here is what put "not set" on screen
      // whenever the API was restarting or Figma was slow, and sent people back
      // to the field to retype a token that was saved and valid.
      .catch((e) => live && setState({ valid: null, reason: errorText(e) }));
    return () => {
      live = false;
    };
  }, []);

  // On blur rather than on every keystroke, and only when something was actually
  // typed — blur also fires when you tab through a field you never touched. The
  // field is cleared either way: what is typed here is write-only, and leaving
  // it populated would suggest otherwise.
  async function save(value: string) {
    const next = value.trim();
    if (!next) return;
    setSaving(true);
    try {
      const r = await send<FigmaTokenCheck>('/api/figmatoken', 'POST', { figmaToken: next });
      setState(r);
      toast(...figmaTokenSavedMessage(r));
    } catch (e) {
      toast('Could not save that token: ' + errorText(e));
    } finally {
      setSaving(false);
      setDraft('');
    }
  }

  const label = figmaTokenLabel(state, saving);
  const pinned = !!state && state.editable === false;

  return (
    <Panel title="Figma token" icon="compare" note="Used by Manual QA">
      <div className="body">
        <p className="muted" style={{ margin: '0 0 12px', maxWidth: 760, fontSize: '12.5px' }}>
          The personal access token <b>Manual QA</b> reads designs with. One token for the
          whole install — whoever runs a comparison uses it, and nobody has to hold their own.
        </p>

        <div className="fieldset" style={{ maxWidth: 520, gap: 4 }}>
          <label className="fieldset-label" htmlFor="figmaToken">
            Token{' '}
            <span className="fieldset-note" style={label.bad ? { color: 'var(--err)' } : undefined}>
              {pinned ? 'set in the environment' : label.text}
            </span>
          </label>
          {/* AdminPasswordInput rather than a real type=password. This field
              saves on blur and whatever arrives replaces a working token — and a
              genuine credential box is exactly what a browser or password
              manager fills in uninvited. It has happened: the file was
              overwritten with an 11-character email address, and the only
              symptom was a 403 that read as "your token expired". lib/figma.js
              refuses that shape server-side; this stops it being offered in the
              first place. */}
          <AdminPasswordInput
            id="figmaToken"
            placeholder={figmaTokenPlaceholder(state)}
            value={draft}
            disabled={pinned}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={(e) => save(e.target.value)}
            style={{
              width: '100%',
              padding: '9px 11px',
              ...FIELD_SURFACE,
              opacity: pinned ? 0.6 : 1,
            }}
          />
          <FigmaTokenHelp />
        </div>

        {pinned ? (
          <p className="muted" style={{ fontSize: '12px', margin: '12px 0 0', maxWidth: 760 }}>
            Locked because <code>FIGMA_TOKEN</code> is set in the environment, which is read first —
            saving here would appear to work and change nothing. Unset it and restart to edit the
            token in the app.
          </p>
        ) : null}
      </div>
    </Panel>
  );
}

/* ---------------- ClickUp ---------------- */

// The two things nobody guesses: the menu item is called "ClickUp API" rather
// than "Apps", and the list id is a number out of the address bar rather than
// anything shown in the interface.
function ClickupHelp() {
  return (
    <p className="muted" style={{ fontSize: '12px', margin: '4px 0 0' }}>
      Make a token at ClickUp → your avatar → <b>Settings</b> → <b>ClickUp API</b> (it is under{' '}
      <i>Integrations &amp; ClickApps</i>, not <i>Apps</i>) → <b>Generate</b>. It starts{' '}
      <code>pk_</code> and never expires. Written to <code>clickup-token.txt</code> beside the app —
      never to the database, and never sent back to a browser.
    </p>
  );
}

// The fallback under the picker, for the cases the picker cannot serve: a token
// that cannot list (restricted workspace), ClickUp being down, or somebody who
// simply has the id already.
//
// It stays because the picker is a network call and the field must not become
// unusable when that call fails. It is no longer the main route, which is the
// correction this whole card went through: a list id cannot be found in
// ClickUp's interface at all, and both addresses a person would reasonably copy
// — the saved view and the folder — carry the wrong thing or nothing.
function ClickupListHelp() {
  return (
    <p className="muted" style={{ fontSize: '12px', margin: '4px 0 0' }}>
      Or paste a list link or id by hand. Note that the address of a list you are
      <i> looking at</i> is usually a saved view and carries no id — right-click the list in the
      sidebar → <b>Copy link</b> for one that does. Every site files into this one list, and each
      task is titled with the site it came from.
    </p>
  );
}

/** The destination, chosen from the workspace rather than typed.
 *
 *  Loaded on demand rather than when the card mounts: it is roughly ten calls
 *  to ClickUp, and most visits to this panel are about the mail server. */
function ClickupListPicker({
  value,
  disabled,
  onPick,
}: {
  value: string;
  disabled: boolean;
  onPick: (id: string) => void;
}) {
  const [lists, setLists] = useState<{ id: string; name: string; group: string }[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  async function load() {
    setLoading(true);
    setError('');
    try {
      const r = await api<{ lists: { id: string; name: string; group: string }[] }>(
        '/api/clickup/lists'
      );
      setLists(r.lists);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setLoading(false);
    }
  }

  if (!lists) {
    return (
      <div style={{ marginBottom: 8 }}>
        <button type="button" className={LINK_BUTTON} onClick={load} disabled={disabled || loading}>
          {loading ? 'Reading your ClickUp lists…' : 'Choose from your ClickUp lists'}
        </button>
        {error ? (
          <p className="muted" style={{ fontSize: '12px', margin: '4px 0 0', color: 'var(--err)' }}>
            {error}
          </p>
        ) : null}
      </div>
    );
  }

  // Grouped the way ClickUp's sidebar groups them, because a folder's first list
  // is called "List" by default and a real workspace holds a dozen of those —
  // the group is the only thing that tells them apart.
  const groups = [...new Set(lists.map((l) => l.group))];

  return (
    <select
      value={value}
      disabled={disabled}
      onChange={(e) => onPick(e.target.value)}
      style={{ width: '100%', padding: '9px 11px', marginBottom: 8, ...FIELD_SURFACE }}
    >
      <option value="">Choose a list…</option>
      {groups.map((g) => (
        <optgroup key={g} label={g}>
          {lists
            .filter((l) => l.group === g)
            .map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
        </optgroup>
      ))}
    </select>
  );
}

/**
 * Where the Send to ClickUp button on the SEO tab gets its credentials.
 *
 * Its own card and outside the mail <form>, for the same two reasons the Figma
 * card is: these are different credentials saved to a different endpoint the
 * moment you leave the field, and inside the form Enter would submit the SMTP
 * settings from a box that has nothing to do with them.
 */
function ClickupSection() {
  const toast = useToast();
  const [state, setState] = useState<ClickupState | null>(null);
  const [error, setError] = useState('');
  // Write-only, like the Figma field: posted on blur and cleared, so it never
  // holds a token between edits.
  const [token, setToken] = useState('');
  const [list, setList] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let live = true;
    api<ClickupState>('/api/clickup')
      .then((r) => {
        if (!live) return;
        setState(r);
        setList(r.listId || '');
      })
      // The request failed, so we know nothing — not that nothing is set. Saying
      // "not configured" here is what sends people to retype a token that was
      // fine, and it is the mistake the Figma card above records having made.
      .catch((e) => live && setError(errorText(e)));
    return () => {
      live = false;
    };
  }, []);

  async function save(body: Record<string, string>, what: string) {
    setSaving(true);
    try {
      const r = await send<ClickupState>('/api/clickup', 'POST', body);
      setState(r);
      setList(r.listId || '');
      toast(`ClickUp ${what} saved`, true);
    } catch (e) {
      // Default tone — red, which is the whole point of not passing `true`.
      toast(`Could not save the ClickUp ${what}: ` + errorText(e));
    } finally {
      setSaving(false);
      setToken('');
    }
  }

  const tokenPinned = !!state && state.tokenEditable === false;
  const listPinned = !!state && state.listEditable === false;

  const tokenNote = () => {
    if (saving) return 'saving…';
    if (!state) return error ? 'could not be checked' : 'checking…';
    if (tokenPinned) return 'set in the environment';
    return state.tokenConfigured ? 'set' : 'not set';
  };

  return (
    <Panel title="ClickUp" icon="compare" note="Used by Send to ClickUp on the SEO tab">
      <div className="body">
        <p className="muted" style={{ margin: '0 0 12px', maxWidth: 760, fontSize: '12.5px' }}>
          Files a failing SEO check as a ClickUp task, one task per check, from the button on the
          row. Nothing is sent automatically — a run never files anything on its own.
        </p>

        {error ? (
          <p className="muted" style={{ margin: '0 0 12px', fontSize: '12.5px', color: 'var(--err)' }}>
            Could not read the current ClickUp settings: {error}
          </p>
        ) : null}

        <div className="fieldset" style={{ maxWidth: 520, gap: 4 }}>
          <label className="fieldset-label" htmlFor="clickupToken">
            API token <span className="fieldset-note">{tokenNote()}</span>
          </label>
          {/* AdminPasswordInput rather than type=password, for the reason written
              on the Figma field above: this saves on blur and whatever arrives
              replaces a working token, and a real credential box is what a
              password manager fills in uninvited. */}
          <AdminPasswordInput
            id="clickupToken"
            placeholder={state && state.tokenConfigured ? 'A token is set — paste a new one to replace it' : 'pk_…'}
            value={token}
            disabled={tokenPinned}
            onChange={(e) => setToken(e.target.value)}
            onBlur={(e) => {
              const v = e.target.value.trim();
              if (v) save({ clickupToken: v }, 'token');
            }}
            style={{
              width: '100%',
              padding: '9px 11px',
              ...FIELD_SURFACE,
              opacity: tokenPinned ? 0.6 : 1,
            }}
          />
          <ClickupHelp />
        </div>

        <div className="fieldset" style={{ maxWidth: 520, gap: 4, marginTop: 16 }}>
          <label className="fieldset-label" htmlFor="clickupList">
            Destination list{' '}
            <span className="fieldset-note">{listPinned ? 'set in the environment' : ''}</span>
          </label>
          {/* Only once a token is set: without one the picker can only fail, and
              offering a button that cannot work is worse than not offering it. */}
          {state && state.tokenConfigured && !listPinned ? (
            <ClickupListPicker
              value={list}
              disabled={listPinned}
              onPick={(id) => {
                setList(id);
                if (id) save({ clickupListId: id }, 'list');
              }}
            />
          ) : null}
          <input
            id="clickupList"
            type="text"
            placeholder="Paste the list link, or its id"
            value={list}
            disabled={listPinned}
            onChange={(e) => setList(e.target.value)}
            onBlur={(e) => {
              const v = e.target.value.trim();
              // Only when it changed. Blur fires on a field you tabbed through
              // without touching, and re-saving the same value would toast at
              // somebody who did nothing.
              if (v && v !== (state ? state.listId || '' : '')) save({ clickupListId: v }, 'list');
            }}
            style={{
              width: '100%',
              padding: '9px 11px',
              ...FIELD_SURFACE,
              opacity: listPinned ? 0.6 : 1,
            }}
          />
          <ClickupListHelp />
        </div>

        {tokenPinned || listPinned ? (
          <p className="muted" style={{ fontSize: '12px', margin: '12px 0 0', maxWidth: 760 }}>
            Locked because <code>{tokenPinned ? 'CLICKUP_TOKEN' : 'CLICKUP_LIST_ID'}</code> is set in
            the environment, which is read first — saving here would appear to work and change
            nothing. Unset it and restart to edit in the app.
          </p>
        ) : null}
      </div>
    </Panel>
  );
}

export function SettingsPanel() {
  const toast = useToast();
  const [status, setStatus] = useState<MailStatus | null>(null);
  const [error, setError] = useState('');
  const [form, setForm] = useState<MailSettings>(BLANK);
  const [password, setPassword] = useState('');
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [checking, setChecking] = useState(false);
  const [diagnosis, setDiagnosis] = useState<MailDiagnosis | null>(null);
  const passRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const data = await api<MailStatus>('/api/mail');
      setStatus(data);
      setForm(data.settings);
      // Never prefilled: the panel is not sent the stored password, so an empty
      // box means "leave it as it is" rather than "clear it".
      setPassword('');
      setError('');
    } catch (e) {
      setError(errorText(e));
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // The Figma token is still offered when the mail status will not load: the two
  // are separate endpoints holding separate credentials, and there is no reason a
  // mail lookup failing should take the only place to replace a Figma token with
  // it.
  if (error)
    return (
      <>
        <Panel title="Mail server" icon="inbox">
          <div className="body muted">Could not load the mail settings: {error}</div>
        </Panel>
        <FigmaTokenSection />
        <ClickupSection />
      </>
    );
  if (!status)
    return (
      <>
        <Panel title="Mail server" icon="inbox">
          <div className="body">Loading…</div>
        </Panel>
        <FigmaTokenSection />
        <ClickupSection />
      </>
    );

  const isPinned = (f: MailField) => status.pinned.includes(f);
  const set = (field: keyof MailSettings) => (v: string) => setForm((p) => ({ ...p, [field]: v }));

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      // `appUrl` is deliberately absent: the form does not offer it, so it must
      // not send it either — round-tripping a field nobody edited is how a
      // value set elsewhere gets quietly overwritten.
      const { appUrl: _appUrl, ...mail } = form;
      const body: Record<string, unknown> = { ...mail };
      // Only sent when something was typed, so saving the host does not wipe a
      // password the panel was never shown.
      if (password) body.password = password;
      const data = await send<MailStatus>('/api/mail', 'POST', body);
      setStatus(data);
      setForm(data.settings);
      setPassword('');
      // A check run against the old settings would sit under the form
      // describing a server that is no longer the saved one.
      setDiagnosis(null);
      if (data.refused?.length) {
        toast(
          `Saved, except ${data.refused.join(', ')} — those are set in the environment and cannot be changed here.`
        );
      } else {
        toast('Settings saved.', true);
      }
    } catch (err) {
      // The form keeps what was typed, so a rejected port can be corrected
      // without filling the whole thing in again.
      toast(errorText(err));
    }
    setSaving(false);
  }

  async function clearPassword() {
    try {
      await send('/api/mail', 'POST', { clearPassword: true });
      await load();
      toast('Stored password removed.', true);
    } catch (err) {
      toast(errorText(err));
    }
  }

  async function sendTest() {
    setTesting(true);
    try {
      const r = await send<{ sentTo: string }>('/api/mail/test', 'POST');
      toast(`Test email sent to ${r.sentTo} — check your inbox.`, true);
    } catch (err) {
      toast(errorText(err));
    }
    // The badge shows the outcome of the last send, and this was one. Status
    // only, so nothing typed into the form is touched.
    try {
      setStatus(await api<MailStatus>('/api/mail'));
    } catch {
      /* the toast has already said what happened */
    }
    setTesting(false);
  }

  async function checkConnection() {
    setChecking(true);
    setDiagnosis(null);
    try {
      setDiagnosis(await send<MailDiagnosis>('/api/mail/diagnose', 'POST'));
    } catch (err) {
      toast(errorText(err));
    }
    setChecking(false);
  }

  function useGmail() {
    setForm((prev) => ({
      ...prev,
      host: isPinned('host') ? prev.host : GMAIL.host,
      port: isPinned('port') ? prev.port : GMAIL.port,
      // The port decides the encryption, and 587 is STARTTLS.
      secure: isPinned('secure') ? prev.secure : '',
    }));
    toast(GMAIL.note, true);
    passRef.current?.focus();
  }

  const secureValue = form.secure === '1' ? 'on' : form.secure === '0' ? 'off' : 'auto';
  const anyPinned = status.pinned.length > 0;

  // The test sends with the *saved* settings, because that is what the server
  // has. Typing a from-address and pressing Test without saving sends with the
  // old one and reports a failure about a value no longer on screen — which is
  // exactly what happened the first time this panel was used in anger. So the
  // button says what it needs rather than quietly using stale values.
  const dirty =
    !!password || (Object.keys(status.settings) as (keyof MailSettings)[]).some((k) => form[k] !== status.settings[k]);
  const testLabel = testing ? 'Sending…' : dirty ? 'Save first, then test' : 'Send a test email to myself';

  return (
    <>
      {/* Two cards, and so two titles — the page header says "Settings", which
          names the group rather than either of the credentials in it. A single
          card held both, and the Figma token read as a footnote to the mail
          server it has nothing to do with. */}
      <Panel title="Mail server (SMTP)" icon="inbox" note="Sends password reset links">
        <div className="body">
          <p style={{ margin: '0 0 12px', maxWidth: 760, fontSize: 13 }}>
            {/* Green only once a send has actually gone through with these
                settings. It used to go green the moment a server name was
                saved, and sat there saying MAIL WORKING above a test that
                timed out. */}
            {status.configured ? (
              <>
                {!status.lastResult ? (
                  <span className="pill paused">NOT TESTED YET</span>
                ) : status.lastResult.ok ? (
                  <span className="pill pass">MAIL WORKING</span>
                ) : (
                  <span className="pill issues">MAIL FAILING</span>
                )}{' '}
                Reset links are sent from <code>{status.effectiveFrom}</code> and point at{' '}
                <code>{status.effectiveAppUrl}</code>.
                {!status.lastResult ? (
                  <span className="muted">
                    {' '}
                    Nothing has been sent with these settings yet — send a test to find out whether
                    they work.
                  </span>
                ) : status.lastResult.ok ? (
                  <span className="muted"> Last sent successfully {timeAgo(status.lastResult.at)}.</span>
                ) : (
                  <span className="mt-1.5 block text-[12.5px] text-[var(--err)]">
                    The last send failed {timeAgo(status.lastResult.at)}: {status.lastResult.error}
                  </span>
                )}
              </>
            ) : (
              <>
                <span className="pill paused">MAIL NOT SET UP</span>{' '}
                <b>Forgot your password?</b> on the sign-in page currently reaches nobody — somebody
                locked out needs a super admin to set them a password from <b>Users</b>, or{' '}
                <code>npm run reset-password</code> on the server.
              </>
            )}
          </p>

          {/* Only once there *is* a mail server. The unconfigured warning ends
              "set one under Administration → Settings", which is where the
              reader already is — it is written for the startup log and for
              nobody standing here. The pill above has said the same thing
              already. */}
          {status.configured && status.warnings.length ? (
            <ul
              className="muted"
              style={{ margin: '0 0 12px 18px', maxWidth: 760, fontSize: '12.5px', padding: 0 }}
            >
              {status.warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          ) : null}

          <form onSubmit={save}>
            {/* The SectionHeading that named this "Mail server (SMTP)" is gone —
                the card's own title says it now, directly above. */}
            <p className="muted" style={{ margin: '0 0 12px', maxWidth: 760, fontSize: '12.5px' }}>
              Where password reset emails are sent from. Saved here and used immediately — no
              restart.{' '}
              <button type="button" className={LINK_BUTTON} onClick={useGmail}>
                Fill in Gmail settings
              </button>
            </p>

            <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
              <SettingField
                id="smtpHost"
                label="Server"
                placeholder="smtp.gmail.com"
                value={form.host}
                onChange={set('host')}
                pinned={isPinned('host')}
                width={320}
              />
              <SettingField
                id="smtpPort"
                label="Port"
                placeholder="587"
                value={form.port}
                onChange={set('port')}
                pinned={isPinned('port')}
                width={110}
              />
              <div className="fieldset" style={{ marginBottom: 12, maxWidth: 200, gap: 4 }}>
                <label className="fieldset-label" htmlFor="smtpSecure">
                  Encryption{' '}
                  {isPinned('secure') ? <span className="fieldset-note">from environment</span> : null}
                </label>
                <select
                  id="smtpSecure"
                  value={secureValue}
                  disabled={isPinned('secure')}
                  onChange={(e) =>
                    set('secure')(e.target.value === 'on' ? '1' : e.target.value === 'off' ? '0' : '')
                  }
                  style={{ width: '100%' }}
                >
                  <option value="auto">Automatic</option>
                  <option value="on">TLS (port 465)</option>
                  <option value="off">STARTTLS (port 587)</option>
                </select>
                <p className="muted" style={{ fontSize: '12px', margin: '4px 0 0' }}>
                  Leave on Automatic unless your provider says otherwise.
                </p>
              </div>
            </div>

            {/* Called "Username" until somebody typed their account name into it
                and spent an afternoon on Gmail's `535 BadCredentials`. It is an
                email address for every hosted provider — the exceptions are named
                in the hint rather than left in the label. */}
            <SettingField
              id="smtpUser"
              label="Email"
              hint="The full mailbox address, not just the part before the @. Leave it and the password empty for an unauthenticated relay on your own network — or, for SendGrid and the like, enter the username they give you instead."
              placeholder="you@example.com"
              value={form.user}
              onChange={set('user')}
              pinned={isPinned('user')}
            />

            <div className="fieldset" style={{ marginBottom: 12, maxWidth: 520, gap: 4 }}>
              <label className="fieldset-label" htmlFor="smtpPass">
                Password{' '}
                {isPinned('pass') ? (
                  <span className="fieldset-note">set in the environment</span>
                ) : status.passwordSet ? (
                  <span className="fieldset-note">a password is stored</span>
                ) : null}
              </label>
              <AdminPasswordInput
                id="smtpPass"
                ref={passRef}
                placeholder={status.passwordSet ? 'Leave empty to keep the stored one' : 'Your SMTP password'}
                value={password}
                disabled={isPinned('pass')}
                onChange={(e) => setPassword(e.target.value)}
                style={{ width: '100%', padding: '9px 11px', ...FIELD_SURFACE }}
              />
              <p className="muted" style={{ fontSize: '12px', margin: '4px 0 0' }}>
                Stored in <code>data.db</code> as given — it has to be replayable to the mail server, so
                unlike an account password it cannot be hashed. Protect that file.
                {status.passwordSet && !isPinned('pass') ? (
                  <>
                    {' '}
                    <button type="button" className={LINK_BUTTON} onClick={clearPassword}>
                      Remove the stored password
                    </button>
                  </>
                ) : null}
              </p>
            </div>

            <SettingField
              id="mailFrom"
              label="From address"
              hint="Most providers only accept an address you have verified with them. Left empty, the username is used when it looks like an address."
              placeholder="Simul Digital QA <qa@example.com>"
              value={form.from}
              onChange={set('from')}
              pinned={isPinned('from')}
            />

            {/* A "Public address" field sat here, for the URL reset links are built
                from. Taken out on request: this panel is the mail server and
                nothing else. The setting itself still exists — see appUrl() in
                lib/mailer.js — it is just not asked for here, so it falls back to
                this machine's own address unless APP_URL is set in the
                environment. Still never read from the request's Host header, which
                is the part that matters. Where links currently point is shown in
                the status line at the top of this panel. */}

            <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
              <button type="submit" disabled={saving}>
                {saving ? 'Saving…' : 'Save settings'}
              </button>
              <button
                type="button"
                className="ghost"
                disabled={testing || !status.configured || dirty}
                onClick={sendTest}
                title={
                  !status.configured
                    ? 'Save a mail server first'
                    : dirty
                      ? 'The test uses the saved settings — save your changes first'
                      : ''
                }
              >
                {testLabel}
              </button>
              <button
                type="button"
                className="ghost"
                disabled={checking || !status.configured || dirty}
                onClick={checkConnection}
                title={
                  !status.configured
                    ? 'Save a mail server first'
                    : dirty
                      ? 'The check uses the saved settings — save your changes first'
                      : ''
                }
              >
                {checking ? 'Checking…' : 'Check connection'}
              </button>
            </div>
            <p className="muted" style={{ fontSize: '12px', margin: '8px 0 0', maxWidth: 760 }}>
              The test goes to your own account’s address and nowhere else. It connects, authenticates
              and sends, so a failure here is the mail server’s own words rather than a guess.{' '}
              <b>Check connection</b> is for when the test times out: this server dials the mail server
              on every address on ports 587 and 465, and shows where the traffic stops.
            </p>
            {diagnosis ? <MailDiagnosisResult result={diagnosis} /> : null}
          </form>

          {anyPinned ? (
            <p className="muted" style={{ fontSize: '12px', margin: '18px 0 0', maxWidth: 760 }}>
              Some fields above are locked because an environment variable sets them (
              {status.pinned.map((f, i) => (
                <span key={f}>
                  {i > 0 ? ', ' : ''}
                  <code>{f}</code>
                </span>
              ))}
              ). That wins over anything saved here, so a deployment can take these decisions off
              the screen. Unset the variable and restart to edit them in the app.
            </p>
          ) : null}
        </div>
      </Panel>

      <FigmaTokenSection />
      <ClickupSection />
    </>
  );
}
