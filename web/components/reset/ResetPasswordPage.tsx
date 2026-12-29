'use client';

import { useEffect, useState } from 'react';
import { errorText, sendJson } from '@/lib/api';
import { Brand } from '@/components/shell/Brand';

/**
 * Where an emailed reset link lands.
 *
 * Styled with Tailwind rather than a stylesheet of its own. /login and /setup
 * are hand-written CSS from before the migration and are deliberately unlayered
 * (see styles/tailwind.css); this page is new, so it has nothing to fight with
 * and needs no fifth page stylesheet. The tokens it reads — --panel, --line,
 * --accent and the rest — are the same ones those two use, so the card is their
 * twin without repeating their rules.
 */

// Matches the sign-in and setup cards: same width as /setup, which also carries
// two fields and a strength bar.
const CARD =
  'w-full max-w-[420px] bg-[var(--panel)] border border-[var(--line)] rounded-[14px] px-7 py-[30px]';
const LABEL =
  'block text-xs text-[var(--muted)] mb-1.5 uppercase tracking-[0.04em]';
const INPUT =
  'w-full px-[13px] py-[11px] text-[15px] mb-1.5 bg-[var(--panel2)] border border-[var(--line)] ' +
  'rounded-lg text-[var(--text)] focus:outline-none focus:border-[var(--gold)] focus:shadow-[var(--focus-ring)]';
const HINT = 'text-xs text-[var(--muted)] mt-0 mb-4';
const BUTTON =
  'w-full p-3 text-[15px] font-semibold cursor-pointer bg-[var(--accent)] text-[var(--on-accent)] ' +
  'border-0 rounded-lg mt-2 hover:bg-[var(--accent2)] disabled:opacity-55 disabled:cursor-not-allowed';
const ERR =
  'bg-[rgba(225,29,72,.08)] border border-[rgba(225,29,72,.32)] text-[var(--err)] ' +
  'px-3 py-2.5 rounded-lg mb-4 text-[13px]';
const OK =
  'bg-[rgba(5,150,105,.08)] border border-[rgba(5,150,105,.32)] text-[var(--ok)] ' +
  'px-3 py-2.5 rounded-lg mb-4 text-[13px]';

/** The same rough indicator /setup shows. The server is what enforces the rules. */
function strength(v: string) {
  const variety = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((re) => re.test(v)).length;
  const score = Math.min(100, (v.length / 16) * 70 + variety * 7.5);
  return {
    width: score + '%',
    background: score < 40 ? 'var(--err)' : score < 70 ? '#f59e0b' : 'var(--ok)',
  };
}

type Check = { valid: boolean; username?: string; error?: string };

export function ResetPasswordPage() {
  const [token, setToken] = useState('');
  // 'checking' until the link has been verified, so the form is never shown for
  // a link that cannot work — finding that out after typing and confirming a
  // new password is the annoying version of this page.
  const [phase, setPhase] = useState<'checking' | 'invalid' | 'form' | 'done'>('checking');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  // Read from location rather than useSearchParams: this is the only thing the
  // page needs off the URL, and useSearchParams would put the whole route
  // behind a Suspense boundary for it.
  useEffect(() => {
    const t = new URLSearchParams(window.location.search).get('token') || '';
    setToken(t);
    if (!t) {
      setPhase('invalid');
      setErr('This link is missing its token. Use the link from the email exactly as it arrived.');
      return;
    }
    fetch(`/api/auth/reset/${encodeURIComponent(t)}`)
      .then((r) => r.json())
      .then((d: Check) => {
        if (d.valid) {
          setUsername(d.username || '');
          setPhase('form');
        } else {
          setErr(d.error || 'This link has expired or has already been used.');
          setPhase('invalid');
        }
      })
      .catch(() => {
        setErr('Could not reach the server. Try again in a moment.');
        setPhase('invalid');
      });
  }, []);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setErr('');
    if (password !== confirm) {
      setErr('The two passwords do not match');
      return;
    }
    setBusy(true);
    try {
      await sendJson('/api/auth/reset', { token, password });
      setPhase('done');
    } catch (error) {
      setErr(errorText(error));
    } finally {
      setBusy(false);
    }
  }

  const bar = strength(password);

  return (
    <div className="min-h-screen p-6 flex items-center justify-center">
      <div className={CARD}>
        <h1 className="m-0 mb-5">
          <Brand tone="light" />
        </h1>

        {phase === 'checking' && (
          <p className="m-0 text-[13px] text-[var(--muted)]">Checking your link…</p>
        )}

        {phase === 'invalid' && (
          <>
            <p className="m-0 mb-[22px] text-[13px] text-[var(--muted)]">
              <b className="text-[var(--text)] font-semibold">That link cannot be used.</b> Reset
              links expire an hour after they are sent, and each one works once.
            </p>
            <div className={ERR}>{err}</div>
            <p className="mt-3.5 text-center text-[13px]">
              <a href="/login" className="text-[var(--gold-ink)] no-underline hover:underline">
                ← Back to sign in
              </a>
            </p>
          </>
        )}

        {phase === 'done' && (
          <>
            <p className="m-0 mb-[22px] text-[13px] text-[var(--muted)]">
              <b className="text-[var(--text)] font-semibold">Password changed.</b> Everywhere that
              was signed in as this account has been signed out.
            </p>
            <div className={OK}>You can sign in with your new password now.</div>
            <a href="/login" className={`${BUTTON} block text-center no-underline`}>
              Go to sign in
            </a>
          </>
        )}

        {phase === 'form' && (
          <form onSubmit={onSubmit}>
            <p className="m-0 mb-[22px] text-[13px] text-[var(--muted)]">
              <b className="text-[var(--text)] font-semibold">Hello {username}.</b> Choose a new
              password. This link stops working once you do.
            </p>
            {err && <div className={ERR}>{err}</div>}

            {/* Here so a password manager knows which account it is saving
                against — the field is hidden but not display:none, which some
                managers skip. */}
            <input
              type="text"
              autoComplete="username"
              value={username}
              readOnly
              aria-hidden="true"
              tabIndex={-1}
              className="absolute w-0 h-0 opacity-0 pointer-events-none"
            />

            <label className={LABEL} htmlFor="password">
              New password
            </label>
            <input
              id="password"
              type="password"
              autoComplete="new-password"
              required
              autoFocus
              className={INPUT}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
            <div className="h-1 rounded-[3px] bg-[var(--line)] my-1.5 overflow-hidden">
              <i className="block h-full w-0 transition-[width,background] duration-200" style={bar} />
            </div>
            <p className={HINT}>At least 6 characters. A short phrase beats a mangled word.</p>

            <label className={LABEL} htmlFor="confirm">
              Confirm new password
            </label>
            <input
              id="confirm"
              type="password"
              autoComplete="new-password"
              required
              className={INPUT}
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
            />

            <button type="submit" className={BUTTON} disabled={busy}>
              {busy ? 'Saving…' : 'Set new password'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
