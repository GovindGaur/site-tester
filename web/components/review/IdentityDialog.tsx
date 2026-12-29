'use client';

// Who is leaving this feedback, and can they prove it.
//
// This used to be one promptFields() call: two boxes, a Continue button, done.
// It is its own component now because proving an address is a conversation
// rather than a question — send, wait, check the spam folder, resend, get it
// wrong, try again — and the promise-per-question API in components/Dialog.tsx
// has nowhere to put a request in flight, a resend with a cooldown on it, or a
// second step that can fail and be retried without losing the first.
//
// It keeps that file's shape at the call site (`await askIdentity(...)`) and
// borrows its DialogShell — the backdrop, the focus trap, Escape, the scroll
// lock — but draws its own box.
//
// ---------------- Why it does not look like the other dialogs ----------------
//
// Every other dialog in this app is addressed to somebody who works here: a
// title, a line of explanation, Cancel and a verb, aligned left like the panel
// behind it. This one is addressed to a client who has been sent a link by
// somebody they know, has never seen this app, and is being asked for their
// email address before they are allowed to do anything.
//
// So it is built as a greeting rather than a form: centred, one column, an
// illustrated header, and a single button — there is no second choice to weigh
// up, and offering Cancel beside Continue implies there is. Closing is the X in
// the corner, which is where somebody who does not want to answer looks.
//
// Labels are folded into the placeholders for the same reason: two words of
// chrome above each of two boxes is a form, and this should read as a question.
// The labels stay on the elements as aria-label, because a placeholder is not a
// label to anything that cannot see it.
//
// See lib/reviewers.js for why a code and not a blocklist, and why a code
// rather than a link.

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { errorText, post } from '@/lib/api';
import { DialogShell } from '@/components/Dialog';

/** Kept in step with validateEmail() in lib/reviews.js, which is what decides. */
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

const CODE_LENGTH = 6;

// How long "Resend" stays greyed after a send. Long enough that a second click
// while the first message is still in the queue cannot happen, short enough that
// somebody whose code genuinely did not arrive is not stuck watching a counter.
const RESEND_COOLDOWN_SEC = 30;

export interface Identity {
  name: string;
  email: string;
  /**
   * A freshly minted reviewer token, or null for "nothing new to store" — which
   * is either verification being switched off, or the reviewer keeping the
   * address this browser had already proved.
   */
  token: string | null;
}

export interface IdentityRequest {
  /** `/api/review/<token>` — the base the two identity endpoints hang off. */
  api: string;
  /** The review's name, so the dialog can say what the code is for. */
  reviewTitle?: string;
  name: string;
  email: string;
  /** Whether a code will be asked for. False short-circuits to the old flow. */
  requiresVerification: boolean;
  /** The address this browser has already proved, if any. */
  verifiedEmail: string | null;
  title?: string;
  body?: string;
  confirmLabel?: string;
}

interface Request extends IdentityRequest {
  key: number;
  settle: (v: Identity | null) => void;
}

/**
 * Renders nothing until asked. Returns the opener and the element to mount —
 * the same arrangement DialogProvider uses, minus the context, because exactly
 * one page asks this question.
 */
export function useIdentityDialog() {
  const [req, setReq] = useState<Request | null>(null);
  // Mirrors `req` so a second ask can settle the one already up without reading
  // state it closed over. A dropped promise would hang its caller forever.
  const open = useRef<Request | null>(null);
  const seq = useRef(0);

  const askIdentity = useCallback(
    (opts: IdentityRequest) =>
      new Promise<Identity | null>((resolve) => {
        if (open.current) open.current.settle(null);
        const next: Request = { ...opts, key: (seq.current += 1), settle: resolve };
        open.current = next;
        setReq(next);
      }),
    [],
  );

  // Closing and resolving are one step, so a caller that reloads the review
  // straight afterwards does not do it behind a dialog still on screen.
  const settle = useCallback((current: Request, answer: Identity | null) => {
    open.current = null;
    setReq(null);
    current.settle(answer);
  }, []);

  const identityDialog = useMemo(
    () =>
      req ? (
        <IdentityBox key={req.key} req={req} onSettle={(answer) => settle(req, answer)} />
      ) : null,
    [req, settle],
  );

  return { askIdentity, identityDialog };
}

/* ---------------- The look ---------------- */

// The card. Narrower than .dlg's 440 because it is one centred column rather
// than a form with fields across it, and `overflow-hidden` so the header band
// is clipped to the rounded corners instead of squaring them off.
const BOX =
  'relative w-full max-w-[380px] max-h-[calc(100vh-48px)] overflow-hidden overflow-y-auto ' +
  'rounded-2xl border border-[var(--line)] bg-[var(--panel)] text-[var(--text)] ' +
  'shadow-[0_24px_60px_rgba(23,23,23,.22)]';

const FIELD =
  'w-full rounded-[10px] border bg-[var(--panel)] px-3.5 py-2.5 ' +
  'text-[14px] text-[var(--text)] outline-none transition-colors ' +
  'placeholder:text-[var(--muted)] disabled:opacity-60';

/**
 * The border colour, chosen rather than overridden. Listing both `border-[var(--line)]`
 * and `border-[var(--err)]` on one element looks like the second wins, but two
 * utilities setting the same property are resolved by their order in the
 * generated stylesheet and not by the order they were written — so the field
 * that had been refused kept its ordinary grey border. One class, picked here.
 */
const fieldEdge = (bad: boolean) =>
  bad
    ? 'border-[var(--err)] focus:border-[var(--err)]'
    : 'border-[var(--line)] focus:border-[var(--gold)]';

// Auto-width and centred, as the one thing being asked for. Full width would
// make it read as the bottom of a form.
const PRIMARY =
  'mt-5 inline-flex min-w-[140px] items-center justify-center rounded-[10px] border-0 ' +
  'bg-[var(--accent)] px-7 py-2.5 text-[14px] font-semibold text-[var(--on-accent)] ' +
  'transition-colors hover:bg-[var(--accent-hover)] disabled:cursor-default disabled:opacity-45';

const LINK =
  'border-0 bg-transparent p-0 text-[13px] font-semibold text-[var(--accent2)] underline ' +
  'underline-offset-2 disabled:no-underline disabled:opacity-55';

/**
 * The illustrated header: a tint of the brand accent fading into the card, with
 * the panel colour swelling back up across the bottom so the two meet on a
 * curve rather than a rule.
 *
 * The curve is an SVG rather than a border-radius because it has to be wider
 * than it is tall and flatten at the edges, which a radius cannot do.
 * `preserveAspectRatio="none"` lets one path stretch to any card width.
 */
function Header({ emoji }: { emoji: string }) {
  return (
    <div
      className="relative h-[96px]"
      // Two tints rather than a fade down to the card colour. Fading to the card
      // would land the band's palest point exactly where the curve is drawn, and
      // a curve between two identical colours is not a curve.
      style={{
        background:
          'linear-gradient(180deg, color-mix(in srgb, var(--accent) 40%, var(--panel)) 0%, color-mix(in srgb, var(--accent) 17%, var(--panel)) 100%)',
      }}
    >
      {/* Centred in the band *above* the curve: the bottom 22px is covered by
          the card colour, so centring in the full height would sit it low. */}
      <span className="absolute inset-x-0 top-[13px] text-center text-[44px] leading-none" aria-hidden="true">
        {emoji}
      </span>
      <svg
        className="absolute inset-x-0 bottom-[-1px] h-[22px] w-full"
        viewBox="0 0 100 22"
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <path d="M0,0 Q50,30 100,0 L100,22 L0,22 Z" fill="var(--panel)" />
      </svg>
    </div>
  );
}

function CloseButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label="Close"
      onClick={onClick}
      className="absolute right-3 top-3 z-10 grid h-7 w-7 place-items-center rounded-full border-0
                 bg-transparent text-[20px] leading-none text-[var(--muted)] transition-colors
                 hover:bg-[var(--sunken)] hover:text-[var(--text)]"
    >
      ×
    </button>
  );
}

/* ---------------- The box ---------------- */

type Step = 'who' | 'code';

function IdentityBox({
  req,
  onSettle,
}: {
  req: Request;
  onSettle: (answer: Identity | null) => void;
}) {
  const [step, setStep] = useState<Step>('who');
  const [name, setName] = useState(req.name);
  const [email, setEmail] = useState(req.email);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  // What went wrong, in the reviewer's words. One slot, because only one thing
  // is ever being attempted.
  const [fault, setFault] = useState('');
  // Whether the address was submitted and refused, which is what turns the
  // field red. Separate from `fault` so the *server's* complaints — a code that
  // did not send — do not mark the email box as the thing at fault.
  const [emailBad, setEmailBad] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  // Where the code went, which is not necessarily what is in the box: the
  // reviewer can be editing the address on their way back to the first step.
  const [sentTo, setSentTo] = useState('');

  const nameRef = useRef<HTMLInputElement>(null);
  const codeRef = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const bodyId = useId();
  const errId = useId();

  const cancel = useCallback(() => onSettle(null), [onSettle]);

  // Focus follows the step. The shell only does this once, on open, and the
  // second step arrives without a remount.
  useEffect(() => {
    const el = step === 'who' ? nameRef.current : codeRef.current;
    el?.focus();
    el?.select();
  }, [step]);

  // The resend counter. One interval, cleared when it reaches zero, so a dialog
  // sitting open is not ticking for nothing.
  useEffect(() => {
    if (cooldown <= 0) return;
    const t = setInterval(() => setCooldown((s) => (s <= 1 ? 0 : s - 1)), 1000);
    return () => clearInterval(t);
  }, [cooldown]);

  const trimmedName = name.trim();
  const trimmedEmail = email.trim();
  const emailOk = EMAIL_RE.test(trimmedEmail);

  /** Ask the server to send a code. Shared by Continue and Resend. */
  async function sendCode(to: string) {
    setBusy(true);
    setFault('');
    try {
      await post(req.api + '/identity/code', { email: to, name: trimmedName });
      setSentTo(to);
      setCooldown(RESEND_COOLDOWN_SEC);
      setCode('');
      setStep('code');
      return true;
    } catch (err) {
      // A refused address is the field's fault and is marked as such; a mail
      // server that would not take the message is not, and saying "check the
      // address" about a working one sends the reviewer hunting for a typo that
      // is not there.
      const msg = errorText(err);
      setEmailBad(/address/i.test(msg) && step === 'who');
      setFault(msg);
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function submitWho(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (!trimmedName) {
      setFault('Your name is required');
      return;
    }
    if (!emailOk) {
      setEmailBad(true);
      setFault('Enter a valid email address');
      return;
    }
    setEmailBad(false);

    // Nothing to prove: either the switch is off, or this browser has already
    // proved this exact address and is only here to change the name.
    if (!req.requiresVerification || trimmedEmail.toLowerCase() === (req.verifiedEmail || '')) {
      onSettle({ name: trimmedName, email: trimmedEmail, token: null });
      return;
    }
    await sendCode(trimmedEmail);
  }

  async function submitCode(e: React.FormEvent) {
    e.preventDefault();
    if (busy || code.trim().length !== CODE_LENGTH) return;
    setBusy(true);
    setFault('');
    try {
      const r = await post<{ token: string; email: string }>(req.api + '/identity/verify', {
        email: sentTo,
        code: code.trim(),
      });
      onSettle({ name: trimmedName, email: r.email || sentTo, token: r.token });
    } catch (err) {
      setFault(errorText(err));
      // Clear it either way: a wrong code is not worth editing, and an expired
      // one is not worth re-entering. Both mean "read the next email".
      setCode('');
      codeRef.current?.focus();
    } finally {
      setBusy(false);
    }
  }

  // A value rather than a component: one defined inside a render is a new type
  // on every keystroke, which React unmounts and remounts rather than updates.
  const faultLine = fault ? (
    <em className="mt-2.5 block text-[12.5px] font-semibold not-italic text-[var(--err)]" id={errId}>
      {fault}
    </em>
  ) : null;

  /* ---------------- Step one: who ---------------- */

  if (step === 'who') {
    const title = req.title || 'Who is leaving this feedback?';
    const body =
      req.body ||
      (req.requiresVerification
        ? 'Your name sits beside your comments. We email a short code to confirm your address, so the team can come back to you.'
        : 'Your name sits beside your comments, and your email is how we come back to you about them. Both stay in this browser.');

    return (
      <DialogShell titleId={titleId} bodyId={bodyId} onCancel={cancel} onOpen={noop} className={BOX}>
        <CloseButton onClick={cancel} />
        <Header emoji="👋" />
        {/* noValidate for the same reason components/Dialog.tsx exists at all.
            `type=email` is kept for the keyboard it brings up on a phone, but
            its constraint validation would take the submit before this code
            sees it and answer with the browser's own bubble — drawn over the
            dialog, gone on the next keystroke, and saying "Please enter a part
            following '@'" where this says what to do. */}
        <form onSubmit={submitWho} noValidate className="px-7 pb-8 pt-1 text-center">
          <h2 className="m-0 text-[17px] font-bold leading-snug" id={titleId}>
            {title}
          </h2>
          <p className="mx-auto mb-5 mt-2 text-[13px] leading-relaxed text-[var(--muted)]" id={bodyId}>
            {body}
          </p>

          <input
            ref={nameRef}
            type="text"
            aria-label="Your name"
            className={`${FIELD} ${fieldEdge(false)}`}
            value={name}
            maxLength={60}
            placeholder="Your name"
            disabled={busy}
            onChange={(e) => setName(e.target.value)}
          />
          <input
            type="email"
            aria-label="Your email"
            className={`${FIELD} ${fieldEdge(emailBad)} mt-2.5`}
            value={email}
            maxLength={160}
            placeholder="What’s your email?"
            disabled={busy}
            aria-invalid={emailBad || undefined}
            aria-describedby={fault ? errId : undefined}
            onChange={(e) => {
              setEmail(e.target.value);
              setEmailBad(false);
              setFault('');
            }}
            onBlur={() => setEmailBad(!!trimmedEmail && !emailOk)}
          />

          {faultLine}

          <button type="submit" className={PRIMARY} disabled={busy || !trimmedName || !trimmedEmail}>
            {busy ? 'Sending…' : req.requiresVerification ? 'Send code' : req.confirmLabel || 'Continue'}
          </button>
        </form>
      </DialogShell>
    );
  }

  /* ---------------- Step two: the code ---------------- */

  return (
    <DialogShell titleId={titleId} bodyId={bodyId} onCancel={cancel} onOpen={noop} className={BOX}>
      <CloseButton onClick={cancel} />
      <Header emoji="📬" />
      <form onSubmit={submitCode} noValidate className="px-7 pb-8 pt-1 text-center">
        <h2 className="m-0 text-[17px] font-bold leading-snug" id={titleId}>
          Check your email
        </h2>
        <p className="mx-auto mb-5 mt-2 text-[13px] leading-relaxed text-[var(--muted)]" id={bodyId}>
          We have sent a {CODE_LENGTH}-digit code to{' '}
          <strong className="font-semibold text-[var(--text)]">{sentTo}</strong>. It expires in 10
          minutes.
        </p>

        <input
          ref={codeRef}
          type="text"
          aria-label="Your code"
          className={`${FIELD} ${fieldEdge(!!fault)} text-center text-[24px] font-semibold tracking-[0.45em]`}
          value={code}
          maxLength={CODE_LENGTH}
          placeholder="000000"
          disabled={busy}
          // The phone keypad, and the one-time-code hint iOS and Android use to
          // offer the code straight from the notification — which turns this
          // step into a single tap on the devices where typing is worst.
          inputMode="numeric"
          autoComplete="one-time-code"
          aria-invalid={fault ? true : undefined}
          aria-describedby={fault ? errId : undefined}
          onChange={(e) => {
            // Digits only, so a code pasted with a stray space or copied as
            // "Code: 123456" does not have to be cleaned up by hand.
            setCode(e.target.value.replace(/\D/g, '').slice(0, CODE_LENGTH));
            setFault('');
          }}
        />

        {faultLine}

        <button type="submit" className={PRIMARY} disabled={busy || code.length !== CODE_LENGTH}>
          {busy ? 'Checking…' : 'Verify'}
        </button>

        {/* The two ways out of a code that never arrived, under the button
            rather than beside it: neither is the action this step is asking
            for, and dressing them as one would compete with it. */}
        <div className="mt-4 flex flex-wrap items-center justify-center gap-x-3 gap-y-1">
          <button type="button" className={LINK} disabled={busy || cooldown > 0} onClick={() => sendCode(sentTo)}>
            {cooldown > 0 ? `Resend in ${cooldown}s` : 'Resend code'}
          </button>
          <span className="text-[13px] text-[var(--muted)]">·</span>
          <button
            type="button"
            className={LINK}
            disabled={busy}
            onClick={() => {
              setStep('who');
              setFault('');
              setCode('');
            }}
          >
            Use a different address
          </button>
          <span className="basis-full text-[12px] text-[var(--muted)]">
            Not arrived? Check your spam or junk folder.
          </span>
        </div>
      </form>
    </DialogShell>
  );
}

// Suppresses the shell's own opening focus, because the effect above owns it —
// the shell would reach for the first focusable thing in the box, which is now
// the close button in the corner rather than the field being asked for.
function noop() {}
