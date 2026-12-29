'use client';

import { useEffect, useState } from 'react';
import { errorText, sendJson } from '@/lib/api';
import { Brand } from '@/components/shell/Brand';
import type { AuthStatus } from '@/types';

/**
 * A rough length/variety indicator, purely to give feedback while typing — the
 * server is what actually enforces the rules.
 */
function strength(v: string) {
  const variety = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((re) => re.test(v)).length;
  const score = Math.min(100, (v.length / 16) * 70 + variety * 7.5);
  return {
    width: score + '%',
    // amber-500, the palette's own middle step — this was the one hex on the
    // page still set by eye rather than taken from it.
    background: score < 40 ? 'var(--err)' : score < 70 ? '#f59e0b' : 'var(--ok)',
  };
}

export function SetupPage() {
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  // Setup is already done — this page is closed for good.
  useEffect(() => {
    fetch('/api/auth/status')
      .then((r) => r.json())
      .then((d: AuthStatus) => {
        if (!d.needsSetup) location.replace('/login');
      })
      .catch(() => {});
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
      await sendJson('/api/auth/setup', { username, email, password });
      location.replace('/dashboard');
    } catch (error) {
      setErr(errorText(error));
    } finally {
      setBusy(false);
    }
  }

  const bar = strength(password);

  return (
    <form className="card" id="form" onSubmit={onSubmit}>
      {/* Same lockup as /login and the sidebar — see Brand.tsx. */}
      <h1 className="brand">
        <Brand tone="light" />
      </h1>
      <p className="sub">
        <b>Welcome.</b> Create the first account. Once it exists this page closes permanently — add
        anyone else from the dashboard.
      </p>
      <div className={err ? 'err on' : 'err'} id="err">
        {err}
      </div>

      <label htmlFor="username">Username</label>
      <input
        id="username"
        autoComplete="username"
        required
        autoFocus
        value={username}
        onChange={(e) => setUsername(e.target.value)}
      />
      <p className="hint">
        3–40 characters: letters, numbers, dot, dash, underscore. This is the display name — you
        sign in with the address below.
      </p>

      <label htmlFor="email">Email</label>
      <input
        id="email"
        type="email"
        autoComplete="email"
        required
        value={email}
        onChange={(e) => setEmail(e.target.value)}
      />
      <p className="hint">
        What you sign in with, and where a reset link is sent if you forget this password.
      </p>

      <label htmlFor="password">Password</label>
      <input
        id="password"
        type="password"
        autoComplete="new-password"
        required
        value={password}
        onChange={(e) => setPassword(e.target.value)}
      />
      <div className="strength">
        <i id="bar" style={bar} />
      </div>
      <p className="hint">At least 6 characters. A short phrase beats a mangled word.</p>

      <label htmlFor="confirm">Confirm password</label>
      <input
        id="confirm"
        type="password"
        autoComplete="new-password"
        required
        value={confirm}
        onChange={(e) => setConfirm(e.target.value)}
      />

      <button type="submit" id="submit" disabled={busy}>
        {busy ? 'Creating…' : 'Create account & sign in'}
      </button>
    </form>
  );
}
