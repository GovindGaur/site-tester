'use client';

// The app's own confirm and prompt, in place of the browser's.
//
// Every destructive action in the ported pages guarded itself with
// window.confirm(), and the two places that need a name asked with
// window.prompt(). Both are drawn by the browser rather than by the page, and
// that costs more than the styling:
//
//   - the message is prefixed with the origin ("localhost:3000 says"), which
//     reads as a browser warning about the site rather than the site asking a
//     question;
//   - the buttons are OK and Cancel whatever the action is, so the one that
//     deletes a review and the one that saves a name are the same word, and the
//     destructive choice cannot be marked as such or moved off the default;
//   - the text is one flat string, so a title and its explanation are separated
//     by nothing but a line break;
//   - they block the whole tab synchronously — timers stop, and on the
//     dashboard, which redraws its table every two seconds, the page behind
//     freezes mid-poll;
//   - prompt() returns a bare string, so "apply this test case to which sites?"
//     became a numbered list to read and comma-separated indices to type back;
//   - a browser that has had "prevent additional dialogs" ticked, or a page in
//     a sandboxed frame, silently returns false/null — which reads to this code
//     exactly like the person pressing Cancel.
//
// This is a promise instead: `if (!(await confirm({...}))) return;` at the call
// site, in place of `if (!confirm('...')) return;`.
//
// Structured like LightboxProvider — one host near the root of the tree, opened
// by a hook — with three things it adds, all of which the native dialogs got for
// free and a div does not: focus moves into the dialog and back to the button
// that opened it, Tab is trapped inside it, and Escape closes it.

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';

/* ---------------- What callers pass ---------------- */

export interface ConfirmOptions {
  /** The question, as a heading. Short — the detail goes in `body`. */
  title: string;
  body?: string;
  /**
   * Name the action rather than agreeing with it: "Delete review", not "OK". It
   * is the last thing read before an irreversible click, and it is what the
   * screen reader announces on the focused button.
   */
  confirmLabel?: string;
  cancelLabel?: string;
  /** Red confirm button, and focus starts on Cancel instead of it. */
  danger?: boolean;
}

export interface PromptOptions {
  title: string;
  body?: string;
  /** Label for the field. Left off, the title stands in for it. */
  label?: string;
  initial?: string;
  placeholder?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  maxLength?: number;
}

/** One input in a `promptFields` dialog. */
export interface PromptField {
  /** Key this field's value comes back under. */
  name: string;
  label: string;
  initial?: string;
  placeholder?: string;
  maxLength?: number;
  /** `email` gets the matching keyboard on a phone; anything else is text. */
  type?: 'text' | 'email';
  /** Blank blocks the confirm button. Default true — an optional field is rare here. */
  required?: boolean;
  /**
   * Said about a filled-in value that is still wrong: return the complaint, or
   * null if it is fine. Shown under the field *and* used to block the confirm
   * button, so one function answers both questions and they cannot disagree —
   * a dialog that refuses to submit while showing no reason is the worst of it.
   *
   * Not called on an empty value: "required" is already said by the disabled
   * button, and an error under a field nobody has typed in yet reads as a
   * telling-off for opening the dialog.
   */
  validate?(value: string): string | null;
}

export interface FieldsOptions {
  title: string;
  body?: string;
  fields: PromptField[];
  confirmLabel?: string;
  cancelLabel?: string;
}

export interface Choice {
  id: string;
  name: string;
  /** Second line, quieter — a URL, a count, whatever tells two apart. */
  note?: string;
}

export interface ChooseOptions {
  title: string;
  body?: string;
  choices: Choice[];
  /** Ids ticked when it opens. Pass every id for an all-by-default list. */
  initial?: string[];
  confirmLabel?: string;
  cancelLabel?: string;
}

interface DialogValue {
  /** Resolves true if confirmed, false on Cancel, Escape or backdrop. */
  confirm(options: ConfirmOptions): Promise<boolean>;
  /** Resolves the trimmed text, or null if dismissed. Never resolves ''. */
  promptText(options: PromptOptions): Promise<string | null>;
  /**
   * Several fields at once, resolving the trimmed values keyed by field name,
   * or null if dismissed. Every required field is non-empty and has passed its
   * own `validate` by the time this resolves, so the caller can use what comes
   * back without re-checking it.
   */
  promptFields(options: FieldsOptions): Promise<Record<string, string> | null>;
  /** Resolves the ticked ids in `choices` order, or null if dismissed. */
  chooseMany(options: ChooseOptions): Promise<string[] | null>;
}

/* ---------------- The one open request ---------------- */

type Request =
  | { key: number; kind: 'confirm'; opts: ConfirmOptions; settle: (v: boolean) => void }
  | { key: number; kind: 'prompt'; opts: PromptOptions; settle: (v: string | null) => void }
  | {
      key: number;
      kind: 'fields';
      opts: FieldsOptions;
      settle: (v: Record<string, string> | null) => void;
    }
  | { key: number; kind: 'choose'; opts: ChooseOptions; settle: (v: string[] | null) => void };

/** Everything a dialog can answer with, across the kinds. */
type Answer = boolean | string | string[] | Record<string, string> | null;

/** What dismissing each kind resolves to. */
function dismiss(req: Request) {
  if (req.kind === 'confirm') req.settle(false);
  else req.settle(null);
}

// No no-op default. A confirm() that resolved nothing would hang the `await`
// and leave the button dead; one that resolved false would quietly cancel every
// delete in the app. Either way the missing provider is the bug, so say so.
const DialogContext = createContext<DialogValue | null>(null);

export function useDialog(): DialogValue {
  const value = useContext(DialogContext);
  if (!value) throw new Error('useDialog() requires a <DialogProvider> above it');
  return value;
}

export function DialogProvider({ children }: { children: React.ReactNode }) {
  const [req, setReq] = useState<Request | null>(null);

  // Mirrors `req` so an opener can settle whatever is already up without
  // reading state it closed over. `key` remounts the box per request, so a
  // second prompt starts from its own initial value and not the last one's
  // typing.
  const open = useRef<Request | null>(null);
  const seq = useRef(0);

  const put = useCallback((make: (key: number) => Request) => {
    // Cannot normally happen — the dialog is modal, so there is nothing to
    // click while one is up. But a leaked promise would hang its caller
    // forever, so the displaced request is dismissed rather than dropped.
    if (open.current) dismiss(open.current);
    const next = make((seq.current += 1));
    open.current = next;
    setReq(next);
  }, []);

  const confirm = useCallback(
    (opts: ConfirmOptions) =>
      new Promise<boolean>((resolve) => {
        put((key) => ({ key, kind: 'confirm', opts, settle: resolve }));
      }),
    [put],
  );

  const promptText = useCallback(
    (opts: PromptOptions) =>
      new Promise<string | null>((resolve) => {
        put((key) => ({ key, kind: 'prompt', opts, settle: resolve }));
      }),
    [put],
  );

  const promptFields = useCallback(
    (opts: FieldsOptions) =>
      new Promise<Record<string, string> | null>((resolve) => {
        put((key) => ({ key, kind: 'fields', opts, settle: resolve }));
      }),
    [put],
  );

  const chooseMany = useCallback(
    (opts: ChooseOptions) =>
      new Promise<string[] | null>((resolve) => {
        put((key) => ({ key, kind: 'choose', opts, settle: resolve }));
      }),
    [put],
  );

  const value = useMemo<DialogValue>(
    () => ({ confirm, promptText, promptFields, chooseMany }),
    [confirm, promptText, promptFields, chooseMany],
  );

  // Closing and resolving are one step: the box is gone before the caller's
  // `await` continues, so a handler that reloads a panel straight afterwards
  // does not do it behind a dialog still on screen.
  const settle = useCallback((current: Request, answer: Answer) => {
    open.current = null;
    setReq(null);
    (current.settle as (v: typeof answer) => void)(answer);
  }, []);

  return (
    <DialogContext.Provider value={value}>
      {children}
      {req ? (
        <DialogBox key={req.key} req={req} onSettle={(answer) => settle(req, answer)} />
      ) : null}
    </DialogContext.Provider>
  );
}

/* ---------------- The box ---------------- */

const FOCUSABLE = 'button:not([disabled]), input:not([disabled]), [href], [tabindex]:not([tabindex="-1"])';

/**
 * The modal itself, without any opinion about what is inside it: the backdrop,
 * the three things a native dialog got for free and a div does not — focus moved
 * in and handed back, Tab trapped, Escape closing — and the scroll lock.
 *
 * Exported because the review page's identity flow is two steps with a resend
 * button and a request in flight, which the promise-per-question API below
 * cannot express. Sharing the shell is what keeps that dialog from being a
 * second, slightly different modal: without it, the one asking a client for a
 * code would be the one in the app that Escape did not close.
 */
export function DialogShell({
  titleId,
  bodyId,
  onCancel,
  onOpen,
  className = 'dlg',
  children,
}: {
  titleId: string;
  bodyId?: string;
  onCancel: () => void;
  /** Where focus lands. Default: the first focusable thing in the box. */
  onOpen?: () => void;
  /**
   * The box itself. Defaults to the app's standard `.dlg` card; the review
   * page's identity dialog passes its own, because it is a different shape —
   * centred, with an illustrated header — and everything this component
   * actually provides is about behaviour rather than looks.
   */
  className?: string;
  children: React.ReactNode;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  // Read through a ref so the mount effect can stay a mount effect: the caller
  // passes a fresh closure on every render, and depending on it would move
  // focus again on each keystroke.
  const openRef = useRef(onOpen);
  openRef.current = onOpen;

  /* --- Focus. Native dialogs did this; a div has to be told. --- */
  useEffect(() => {
    // The button that opened it still holds focus at this point, so it is the
    // thing to hand focus back to on the way out. It may have been the row's
    // own delete button and the row may now be gone — hence the guard; focus
    // falls back to <body>, which is where a native dialog would have left it
    // too.
    const opener = document.activeElement as HTMLElement | null;

    if (openRef.current) openRef.current();
    else boxRef.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus();

    return () => {
      if (opener && document.contains(opener)) opener.focus();
    };
  }, []);

  /* --- Escape, and Tab kept inside the box. --- */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCancel();
        return;
      }
      if (e.key !== 'Tab') return;
      const box = boxRef.current;
      if (!box) return;
      // Read on each press rather than once: the confirm button's disabled
      // state changes as boxes are ticked, and a stale list would tab to a
      // button that can no longer take focus.
      const stops = Array.from(box.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (!stops.length) return;
      const first = stops[0];
      const last = stops[stops.length - 1];
      const active = document.activeElement;
      // The `!box.contains` arms matter: focus starts on a button inside, but
      // one Shift+Tab out of the page's chrome would otherwise escape into the
      // frozen page behind, where every control still looks clickable.
      if (e.shiftKey && (active === first || !box.contains(active))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (active === last || !box.contains(active))) {
        e.preventDefault();
        first.focus();
      }
    };
    // Capture, so a page-level key handler cannot swallow Escape first.
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [onCancel]);

  /* --- Nothing scrolls behind a modal. --- */
  useEffect(() => {
    document.body.style.setProperty('overflow', 'hidden');
    return () => {
      document.body.style.removeProperty('overflow');
    };
  }, []);

  return (
    // mousedown, not click: a click whose press began on the text inside and
    // whose release happened out here — an overrun text selection — would
    // otherwise count as dismissing the dialog.
    <div
      className="dlg-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <div
        className={className}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={bodyId}
        ref={boxRef}
      >
        {children}
      </div>
    </div>
  );
}

function DialogBox({ req, onSettle }: { req: Request; onSettle: (answer: Answer) => void }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const okRef = useRef<HTMLButtonElement>(null);

  const [text, setText] = useState(req.kind === 'prompt' ? (req.opts.initial ?? '') : '');
  const [picked, setPicked] = useState<Set<string>>(
    () => new Set(req.kind === 'choose' ? (req.opts.initial ?? []) : []),
  );

  const fields = req.kind === 'fields' ? req.opts.fields : [];
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(fields.map((f) => [f.name, f.initial ?? ''])),
  );
  // Which fields have been left, so a complaint about a half-typed address
  // waits until the reviewer has finished typing it. "p" is not a valid email
  // and saying so after one keystroke is not help.
  const [touched, setTouched] = useState<Record<string, boolean>>({});

  const titleId = useId();
  const bodyId = useId();
  const fieldId = useId();

  const cancel = useCallback(
    () => onSettle(req.kind === 'confirm' ? false : null),
    [onSettle, req.kind],
  );

  // Where focus lands when the box opens, which is the one thing the shell
  // cannot work out for itself: a field to type in beats the buttons, and the
  // destructive button is never the default.
  const openFocus = () => {
    if (inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    } else if (req.kind === 'confirm' && req.opts.danger) {
      // Enter and a stray second Return keypress land on Cancel, which is the
      // recoverable answer.
      cancelRef.current?.focus();
    } else {
      okRef.current?.focus();
    }
  };

  const choices = req.kind === 'choose' ? req.opts.choices : [];
  const allPicked = choices.length > 0 && picked.size === choices.length;

  const trimmed = (f: PromptField) => (values[f.name] ?? '').trim();
  const missing = (f: PromptField) => f.required !== false && !trimmed(f);
  // Only a filled-in value can be *wrong*; an empty required one is merely not
  // finished, and the disabled button already says so.
  const faultOf = (f: PromptField) =>
    !trimmed(f) || !f.validate ? null : f.validate(trimmed(f));

  // What the confirm button cannot yet do anything with. Disabled rather than
  // silently doing nothing on click, which is what prompt() amounted to when
  // you pressed OK on an empty field.
  //
  // A *wrong* value deliberately does not disable it. The browser skips
  // implicit submission when the default button is disabled, and a click on a
  // disabled button neither submits nor moves focus — so a bad address that
  // greyed the button out would leave Enter and the click both doing nothing
  // with no error on screen yet. Submitting and being told why is the way out
  // of that; `submit` refuses the value and reveals the complaint.
  const blocked =
    (req.kind === 'prompt' && !text.trim()) ||
    (req.kind === 'choose' && picked.size === 0) ||
    fields.some(missing);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (blocked) return;
    if (req.kind === 'confirm') onSettle(true);
    else if (req.kind === 'prompt') onSettle(text.trim());
    else if (req.kind === 'fields') {
      if (fields.some(faultOf)) {
        setTouched(Object.fromEntries(fields.map((f) => [f.name, true])));
        return;
      }
      onSettle(Object.fromEntries(fields.map((f) => [f.name, trimmed(f)])));
    } else onSettle(choices.filter((c) => picked.has(c.id)).map((c) => c.id));
  }

  return (
    <DialogShell
      titleId={titleId}
      bodyId={req.opts.body ? bodyId : undefined}
      onCancel={cancel}
      onOpen={openFocus}
    >
      {/* A form, so Enter submits from the field and the buttons keep their
          native submit/button semantics rather than being two onClicks. */}
      <form onSubmit={submit}>
        <h2 className="dlg-title" id={titleId}>
          {req.opts.title}
        </h2>
        {req.opts.body ? (
          <p className="dlg-body" id={bodyId}>
            {req.opts.body}
          </p>
        ) : null}

        {req.kind === 'prompt' ? (
          <label className="dlg-field">
            {req.opts.label ? <span>{req.opts.label}</span> : null}
            <input
              ref={inputRef}
              type="text"
              value={text}
              maxLength={req.opts.maxLength}
              placeholder={req.opts.placeholder}
              onChange={(e) => setText(e.target.value)}
            />
          </label>
        ) : null}

        {fields.map((f, i) => {
          // Shown once they have moved on from the field, or the moment they
          // try to submit — whichever comes first, so pressing Enter on a
          // typo explains itself rather than appearing to do nothing.
          const fault = touched[f.name] ? faultOf(f) : null;
          const errId = fieldId + '-' + f.name;
          return (
            <label className={'dlg-field' + (fault ? ' bad' : '')} key={f.name}>
              <span>{f.label}</span>
              <input
                // The first field is the one focus lands on, which is what
                // openFocus above reaches for.
                ref={i === 0 ? inputRef : undefined}
                type={f.type === 'email' ? 'email' : 'text'}
                value={values[f.name] ?? ''}
                maxLength={f.maxLength}
                placeholder={f.placeholder}
                aria-invalid={fault ? true : undefined}
                aria-describedby={fault ? errId : undefined}
                onChange={(e) => setValues((prev) => ({ ...prev, [f.name]: e.target.value }))}
                onBlur={() => setTouched((prev) => ({ ...prev, [f.name]: true }))}
              />
              {fault ? (
                <em className="dlg-err" id={errId}>
                  {fault}
                </em>
              ) : null}
            </label>
          );
        })}

        {req.kind === 'choose' ? (
          <div className="dlg-list">
            <label className="dlg-check all">
              <input
                type="checkbox"
                checked={allPicked}
                // Half-ticked when some are, so the header reports the state
                // of the list instead of looking simply off.
                ref={(el) => {
                  if (el) el.indeterminate = picked.size > 0 && !allPicked;
                }}
                onChange={(e) =>
                  setPicked(e.target.checked ? new Set(choices.map((c) => c.id)) : new Set())
                }
              />
              <span>Select all</span>
            </label>
            {choices.map((c) => (
              <label className="dlg-check" key={c.id}>
                <input
                  type="checkbox"
                  checked={picked.has(c.id)}
                  onChange={(e) =>
                    setPicked((prev) => {
                      const next = new Set(prev);
                      if (e.target.checked) next.add(c.id);
                      else next.delete(c.id);
                      return next;
                    })
                  }
                />
                <span>{c.name}</span>
                {c.note ? <em>{c.note}</em> : null}
              </label>
            ))}
          </div>
        ) : null}

        <div className="dlg-actions">
          <button type="button" className="dlg-btn" ref={cancelRef} onClick={cancel}>
            {req.opts.cancelLabel ?? 'Cancel'}
          </button>
          <button
            type="submit"
            className={
              'dlg-btn primary' + (req.kind === 'confirm' && req.opts.danger ? ' danger' : '')
            }
            ref={okRef}
            disabled={blocked}
          >
            {req.opts.confirmLabel ?? 'OK'}
          </button>
        </div>
      </form>
    </DialogShell>
  );
}
