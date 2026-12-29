'use client';

import { useEffect, useRef, useState } from 'react';
import { errorText, sendJson } from '@/lib/api';
import { Brand } from '@/components/shell/Brand';
import type { AuthStatus } from '@/types';

export function LoginPage() {
  // Which of the two cards is showing. In the original these were two forms in
  // the document with display toggled; as state it is the same thing said once.
  const [mode, setMode] = useState<'signin' | 'forgot'>('signin');

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const passwordRef = useRef<HTMLInputElement>(null);

  const [fEmail, setFEmail] = useState('');
  const [fErr, setFErr] = useState('');
  const [fOk, setFOk] = useState('');
  const [fBusy, setFBusy] = useState(false);
  const fEmailRef = useRef<HTMLInputElement>(null);

  // Nobody has an account yet — send them to first-run setup instead.
  useEffect(() => {
    fetch('/api/auth/status')
      .then((r) => r.json())
      .then((d: AuthStatus) => {
        if (d.needsSetup) location.replace('/setup');
        else if (d.user) location.replace('/dashboard');
      })
      .catch(() => {});
  }, []);

  async function onSignIn(e: React.FormEvent) {
    e.preventDefault();
    setErr('');
    setBusy(true);
    try {
      await sendJson('/api/auth/login', { email, password });
      location.replace('/dashboard');
    } catch (error) {
      setErr(errorText(error));
      setPassword('');
      passwordRef.current?.focus();
    } finally {
      setBusy(false);
    }
  }

  function showForgot(on: boolean) {
    setMode(on ? 'forgot' : 'signin');
    if (on) {
      // Carry over whatever they already typed — they were most likely trying
      // to sign in as that account.
      setFEmail((cur) => cur || email.trim());
      // The field is only in the document once the card is showing.
      setTimeout(() => fEmailRef.current?.focus(), 0);
    }
  }

  async function onForgot(e: React.FormEvent) {
    e.preventDefault();
    setFErr('');
    setFBusy(true);
    try {
      const data = await sendJson<{ message: string }>('/api/auth/forgot', { email: fEmail });
      // Hide the fields on success so the request can't be fired off repeatedly.
      // The reply says the same thing whether or not the address has an account,
      // which is the point — see /api/auth/forgot.
      setFOk(data.message);
    } catch (error) {
      setFErr(errorText(error));
    } finally {
      setFBusy(false);
    }
  }

  return (
    <>
      <form className="card" id="form" onSubmit={onSignIn} style={{ display: mode === 'signin' ? '' : 'none' }}>
        {/* The product's own lockup, and the h1 with it: this is the first page
            anyone sees, and it used to open on "🔍 Site Tester" — a name and an
            emoji that appear nowhere else in the app. */}
        <h1 className="brand">
          <Brand tone="light" />
        </h1>
        <p className="sub">Sign in to your dashboard.</p>
        <div className={err ? 'err on' : 'err'} id="err">
          {err}
        </div>
        <label htmlFor="email">Email</label>
        <input
          id="email"
          name="email"
          type="email"
          autoComplete="email"
          required
          autoFocus
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
        <label htmlFor="password">Password</label>
        <input
          id="password"
          name="password"
          type="password"
          autoComplete="current-password"
          required
          ref={passwordRef}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <button type="submit" id="submit" disabled={busy}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
        <p className="links">
          <button type="button" className="link" id="forgotLink" onClick={() => showForgot(true)}>
            Forgot your password?
          </button>
        </p>
      </form>

      {/* Self-service: the link goes to the address on the account, and nobody
          else is involved. The reply below is deliberately the same whether or
          not that address has an account here. */}
      <form
        className="card"
        id="forgotForm"
        onSubmit={onForgot}
        style={{ display: mode === 'forgot' ? '' : 'none' }}
      >
        <h1 className="brand">
          <Brand tone="light" />
        </h1>
        {/* The card's own title moved into this line when the emoji heading it
            used to sit in became the brand. Said as the first words rather than
            as a heading, so the two cards stay the same shape. */}
        <p className="sub">
          <b>Forgot your password?</b> Enter your email address and we will send you a link to
          choose a new one.
        </p>
        <div className={fErr ? 'err on' : 'err'} id="ferr">
          {fErr}
        </div>
        <div className={fOk ? 'ok on' : 'ok'} id="fok">
          {fOk}
        </div>
        <div id="forgotFields" style={{ display: fOk ? 'none' : '' }}>
          <label htmlFor="femail">Your email</label>
          <input
            id="femail"
            name="email"
            type="email"
            autoComplete="email"
            required
            ref={fEmailRef}
            value={fEmail}
            onChange={(e) => setFEmail(e.target.value)}
          />
          <button type="submit" id="fsubmit" disabled={fBusy}>
            {fBusy ? 'Sending…' : 'Send reset link'}
          </button>
        </div>
        <p className="links">
          <button type="button" className="link" id="backLink" onClick={() => showForgot(false)}>
            ← Back to sign in
          </button>
        </p>
      </form>
    </>
  );
}
