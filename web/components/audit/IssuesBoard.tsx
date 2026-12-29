'use client';

// The Issues tab: the filter row, and the issue list grouped by severity.
//
// This is the part of the Semrush screen your SeoAudit.tsx already does most of.
// Five things it does not, and which are the reason this file exists:
//
//   1. "How to fix" on the row itself, rather than one level down. It is the
//      question the row provokes, and making it a drill-down means the answer to
//      "is this worth my afternoon?" costs a page change.
//   2. A sparkline on the severity header, not only on the rows — "are errors
//      going up?" is a different question from "is this error going up?".
//   3. Send to… and the hide/ignore eye at the end of each row.
//   4. Categories and severities on one line, with a ••• overflow, instead of
//      two stacked rows of chips.
//   5. A "With issues" chip that can actually be removed, which is why
//      sample.ts carries checks that passed.
//
// Every count is derived from the list at render time — never stored — so
// hiding a row moves every chip it was counted in. That is the one piece of
// state here that could go stale, and deriving it is how it cannot.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { sparkline } from '@/lib/charts';
import { Icon } from '@/components/shell/Icons';
import {
  CATEGORIES,
  ISSUES,
  SEVERITY_LABEL,
  SEVERITY_ORDER,
  VISIBLE_CATEGORIES,
  type AuditIssue,
  type Severity,
} from './sample';

/* ---------------- Small parts ---------------- */

// Rose for what is broken, amber for what is wrong, neutral for what is merely
// worth knowing — the same three the dashboard's severity pills already use.
const SEVERITY_STYLE: Record<Severity, { bar: string; text: string; border: string }> = {
  error: { bar: 'bg-[var(--err)]', text: 'text-[var(--err)]', border: 'border-b-[var(--err)]' },
  warning: { bar: 'bg-[var(--warn)]', text: 'text-[var(--warn)]', border: 'border-b-[var(--warn)]' },
  notice: { bar: 'bg-[var(--muted)]', text: 'text-[var(--muted)]', border: 'border-b-[var(--line)]' },
};

/** The imperative sparkline from lib/charts, mounted into a React subtree —
 *  the same bridge SeoAudit uses, for the same reason: it builds detached DOM
 *  rather than JSX. */
function Spark({ values }: { values: number[] }) {
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    el.replaceChildren();
    // Under two points there is no line to draw, and an empty 74px gap reads as
    // a rendering fault rather than as "this site has only been crawled once".
    if (values.length >= 2) el.appendChild(sparkline(values));
  }, [values]);
  return <span ref={box} className="inline-flex h-[22px] w-[74px] shrink-0 items-center" aria-hidden />;
}

function Chip({
  on,
  onClick,
  count,
  children,
}: {
  on: boolean;
  onClick: () => void;
  count?: number;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={
        'flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border px-2 py-1 text-[12.5px] font-semibold transition-colors ' +
        (on
          ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]'
          : 'border-[var(--line)] bg-[var(--panel)] text-[var(--text)] hover:border-neutral-300 hover:bg-[var(--sunken)]')
      }
    >
      {children}
      {count == null ? null : (
        <span
          className={
            'rounded-full px-1.5 py-px text-[11px] font-medium tabular-nums ' +
            (on ? 'bg-white/20' : 'bg-[var(--sunken)] text-[var(--muted)]')
          }
        >
          {count}
        </span>
      )}
    </button>
  );
}

const NewPill = ({ n }: { n: number }) =>
  n > 0 ? (
    <span className="shrink-0 text-[11.5px] font-medium text-[var(--err)] tabular-nums">
      {n} new {n === 1 ? 'issue' : 'issues'}
    </span>
  ) : (
    // Holds the column open so the sparklines line up down the list. Semrush's
    // rows without a "new" count leave the same gap.
    <span className="shrink-0" aria-hidden />
  );

/** Close on an outside click or Escape. Used by both dropdowns below. */
function useDismiss(onClose: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const away = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', key);
    };
  }, [onClose]);
  return ref;
}

const EyeIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className="size-4" aria-hidden>
    <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7Z" strokeLinecap="round" strokeLinejoin="round" />
    <circle cx="12" cy="12" r="3" />
  </svg>
);

const SendIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className="size-3.5" aria-hidden>
    <path d="M4 15v-1a7 7 0 0 1 7-7h6" strokeLinecap="round" strokeLinejoin="round" />
    <path d="M14 4l4 3-4 3" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

/** Semrush sends an issue to a task board. The destinations are listed because
 *  the row is not finished without them, and the footer says plainly that this
 *  one is a mock — a menu that looks like it filed a ticket and did not is
 *  worse than no menu. */
function SendMenu() {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const ref = useDismiss(close);

  return (
    <div className="relative shrink-0" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-haspopup="menu"
        className="flex cursor-pointer items-center gap-1.5 rounded-md border border-[var(--line)] bg-[var(--panel)] px-2 py-1 text-[11.5px] font-medium text-[var(--muted)] transition-colors hover:border-neutral-300 hover:text-[var(--text)]"
      >
        <SendIcon />
        Send to…
      </button>
      {open ? (
        <div
          role="menu"
          className="absolute top-full right-0 z-20 mt-1 w-[190px] rounded-lg border border-[var(--line)] bg-[var(--panel)] py-1 shadow-lg"
        >
          {['Trello', 'Jira', 'Asana', 'Email a colleague'].map((to) => (
            <button
              key={to}
              type="button"
              role="menuitem"
              onClick={close}
              className="block w-full cursor-pointer border-0 bg-transparent px-3 py-1.5 text-left text-[12.5px] text-[var(--text)] hover:bg-[var(--sunken)]"
            >
              {to}
            </button>
          ))}
          <div className="mt-1 border-t border-[var(--line)] px-3 pt-1.5 pb-0.5 text-[11px] text-[var(--muted)]">
            Demo — nothing is sent.
          </div>
        </div>
      ) : null}
    </div>
  );
}

/* ---------------- One row ---------------- */

function IssueRow({ issue, onHide }: { issue: AuditIssue; onHide: () => void }) {
  const [showFix, setShowFix] = useState(false);
  const style = SEVERITY_STYLE[issue.severity];
  const passed = issue.count === 0;

  return (
    <li className="m-0 border-b border-[var(--line)] last:border-b-0">
      <div className="flex items-center gap-3 py-2.5">
        <span className={'w-[3px] shrink-0 self-stretch rounded-sm ' + (passed ? 'bg-[var(--line)]' : style.bar)} aria-hidden />

        <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-1.5 gap-y-1">
          {/* The count is the link, as it is in Semrush — it is what says how
              much work the row represents. */}
          <button
            type="button"
            onClick={() => setShowFix((v) => !v)}
            className={
              'cursor-pointer border-0 bg-transparent p-0 text-left text-[13px] ' +
              (passed
                ? 'font-normal text-[var(--muted)]'
                : 'font-medium text-[var(--gold-ink)] hover:underline')
            }
          >
            {issue.link}
          </button>
          {issue.tail ? <span className="text-[13px] text-[var(--text)]">{issue.tail}</span> : null}
          <button
            type="button"
            onClick={() => setShowFix((v) => !v)}
            aria-expanded={showFix}
            className="ml-1 cursor-pointer border-0 bg-transparent p-0 text-[12.5px] text-[var(--muted)] underline decoration-dotted underline-offset-2 hover:text-[var(--text)]"
          >
            How to fix
          </button>
        </span>

        {passed ? (
          <span className="shrink-0 text-[11.5px] font-medium text-[var(--ok)]">No issues</span>
        ) : (
          <>
            <NewPill n={issue.newCount} />
            <Spark values={issue.trend} />
          </>
        )}

        <SendMenu />

        <button
          type="button"
          onClick={onHide}
          title="Hide this check"
          aria-label={'Hide: ' + issue.link + ' ' + issue.tail}
          className="shrink-0 cursor-pointer rounded-md border-0 bg-transparent p-1 text-[var(--muted)] transition-colors hover:bg-[var(--sunken)] hover:text-[var(--text)]"
        >
          <EyeIcon />
        </button>
      </div>

      {showFix ? (
        <p className="mt-0 mb-2.5 max-w-[80ch] pl-[15px] text-[12.5px] text-[var(--muted)]">
          <b className="font-semibold text-[var(--text)]">How to fix: </b>
          {issue.fix}
        </p>
      ) : null}
    </li>
  );
}

/* ---------------- The board ---------------- */

/** Element-wise sum of several trends, for the severity header's sparkline. */
const sumTrends = (list: AuditIssue[]): number[] => {
  const len = Math.max(0, ...list.map((i) => i.trend.length));
  return Array.from({ length: len }, (_, i) => list.reduce((n, it) => n + (it.trend[i] ?? 0), 0));
};

export function IssuesBoard() {
  const [category, setCategory] = useState<string>('all');
  const [severity, setSeverity] = useState<Severity | 'all'>('all');
  const [withIssues, setWithIssues] = useState(true);
  const [query, setQuery] = useState('');
  const [hidden, setHidden] = useState<string[]>([]);
  const [overflow, setOverflow] = useState(false);
  const closeOverflow = useCallback(() => setOverflow(false), []);
  const overflowRef = useDismiss(closeOverflow);

  // The set every chip counts against: what has not been hidden, and — while
  // the "With issues" chip is on — only what actually found something.
  const pool = useMemo(() => {
    const live = ISSUES.filter((i) => !hidden.includes(i.id));
    return withIssues ? live.filter((i) => i.count > 0) : live;
  }, [hidden, withIssues]);

  // Searching matches the wording and the area both, because "which check?" and
  // "anything about titles?" are the two ways anybody arrives here.
  const q = query.trim().toLowerCase();
  const shown = pool.filter((i) => {
    if (category !== 'all' && !i.categories.includes(category)) return false;
    if (severity !== 'all' && i.severity !== severity) return false;
    if (!q) return true;
    return (
      i.link.toLowerCase().includes(q) ||
      i.tail.toLowerCase().includes(q) ||
      i.categories.some((c) => c.toLowerCase().includes(q))
    );
  });

  const perCategory = (c: string) => pool.filter((i) => i.categories.includes(c)).length;
  const perSeverity = (s: Severity) => pool.filter((i) => i.severity === s).length;
  const visible = CATEGORIES.slice(0, VISIBLE_CATEGORIES);
  const rest = CATEGORIES.slice(VISIBLE_CATEGORIES);
  // A category chosen from the ••• menu has to stay legible once the menu
  // closes, so the overflow button takes its name instead of the dots.
  const restActive = rest.includes(category as (typeof rest)[number]);

  return (
    <div>
      {/* ---- The filter row ----
          Two groups rather than one long list, because they wrap. Left to a
          single flex row the break lands wherever it happens to fit — mid-way
          through the severities, with the "With issues" chip stranded on the
          next line by its own `ml-auto`. Grouped, the row either fits on one
          line or breaks between the two things it is filtering by.

          The chip paddings and gaps below are tighter than the rest of the app
          on purpose: at the app's usual spacing the eleven chips came to about
          1250px and broke onto a second line on a 1600px screen, which is the
          size this is actually read at. */}
      <div className="mb-3 flex flex-wrap items-center gap-x-2 gap-y-2">
        <div className="flex flex-wrap items-center gap-1">
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search"
          aria-label="Search checks"
          className="h-[30px] w-[132px] rounded-lg border border-[var(--line)] bg-[var(--panel)] px-2.5 text-[12.5px] text-[var(--text)]"
        />

        <Chip on={category === 'all'} onClick={() => setCategory('all')} count={pool.length}>
          All
        </Chip>
        {visible.map((c) => (
          <Chip key={c} on={category === c} onClick={() => setCategory(c)} count={perCategory(c)}>
            {/* Semrush marks its newest category with a spark. Kept because the
                chip row reads as a flat list of equals without it. */}
            {c === 'AI Search' ? <span aria-hidden>✦</span> : null}
            {c}
          </Chip>
        ))}

        <div className="relative shrink-0" ref={overflowRef}>
          <button
            type="button"
            onClick={() => setOverflow((v) => !v)}
            aria-expanded={overflow}
            aria-haspopup="menu"
            aria-label="More areas"
            className={
              'flex cursor-pointer items-center gap-1.5 rounded-lg border px-2 py-1 text-[12.5px] font-semibold transition-colors ' +
              (restActive
                ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]'
                : 'border-[var(--line)] bg-[var(--panel)] text-[var(--text)] hover:border-neutral-300 hover:bg-[var(--sunken)]')
            }
          >
            {restActive ? category : '•••'}
            {restActive ? (
              <span className="rounded-full bg-white/20 px-1.5 py-px text-[11px] font-medium tabular-nums">
                {perCategory(category)}
              </span>
            ) : null}
          </button>
          {overflow ? (
            <div
              role="menu"
              className="absolute top-full left-0 z-20 mt-1 w-[210px] rounded-lg border border-[var(--line)] bg-[var(--panel)] py-1 shadow-lg"
            >
              {rest.map((c) => (
                <button
                  key={c}
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setCategory(c);
                    setOverflow(false);
                  }}
                  className="flex w-full cursor-pointer items-center justify-between gap-3 border-0 bg-transparent px-3 py-1.5 text-left text-[12.5px] text-[var(--text)] hover:bg-[var(--sunken)]"
                >
                  {c}
                  <span className="text-[11px] text-[var(--muted)] tabular-nums">{perCategory(c)}</span>
                </button>
              ))}
            </div>
          ) : null}
        </div>

        </div>

        <div className="flex flex-wrap items-center gap-1">
        {/* A hairline between the two groups of chips. They filter different
            things and the row reads as one long list of nine without it. */}
        <span className="mr-1 hidden h-5 w-px shrink-0 bg-[var(--line)] sm:block" aria-hidden />

        <Chip on={severity === 'all'} onClick={() => setSeverity('all')} count={pool.length}>
          All
        </Chip>
        {SEVERITY_ORDER.map((s) => (
          <Chip key={s} on={severity === s} onClick={() => setSeverity(s)} count={perSeverity(s)}>
            {SEVERITY_LABEL[s]}
          </Chip>
        ))}

        {/* The one chip that is removed rather than toggled — see sample.ts for
            why there are passing checks behind it. */}
        {withIssues ? (
          // Sits directly after Notices rather than pushed to the far end. An
          // `ml-auto` here read as right-aligned only while the row fitted on
          // one line; the moment it wrapped, the chip took a line of its own.
          <span className="ml-1 flex shrink-0 items-center gap-1 rounded-lg border border-[var(--line)] bg-[var(--sunken)] py-1 pr-1 pl-2 text-[12.5px] font-semibold text-[var(--text)]">
            With issues
            <button
              type="button"
              onClick={() => setWithIssues(false)}
              aria-label="Remove the “with issues” filter"
              title="Show checks that passed too"
              className="cursor-pointer rounded border-0 bg-transparent px-1 text-[13px] leading-none text-[var(--muted)] hover:text-[var(--text)]"
            >
              ✕
            </button>
          </span>
        ) : (
          <button
            type="button"
            onClick={() => setWithIssues(true)}
            className="ml-1 shrink-0 cursor-pointer rounded-lg border border-dashed border-[var(--line)] bg-transparent px-2 py-1 text-[12.5px] font-medium text-[var(--muted)] hover:text-[var(--text)]"
          >
            + With issues
          </button>
        )}
        </div>
      </div>

      {/* ---- The list ---- */}
      {!shown.length ? (
        <div className="py-3 text-[12.5px] text-[var(--muted)]">Nothing matches that filter.</div>
      ) : (
        SEVERITY_ORDER.map((s) => {
          const rows = shown.filter((i) => i.severity === s);
          if (!rows.length) return null;
          return (
            <section key={s} className="mb-5">
              <div className={'mb-0.5 flex items-center gap-2 border-b-2 pb-1.5 ' + SEVERITY_STYLE[s].border}>
                <h3 className={'m-0 text-[13px] font-semibold ' + SEVERITY_STYLE[s].text}>
                  {SEVERITY_LABEL[s]} ({rows.length})
                </h3>
                <span
                  className="text-[var(--muted)]"
                  title={
                    s === 'error'
                      ? 'Broken — fix these first.'
                      : s === 'warning'
                        ? 'Wrong, but the page still works.'
                        : 'Worth knowing. Rarely urgent.'
                  }
                >
                  <Icon name="info" className="size-3.5" />
                </span>
                {/* The group's own trend: "are errors going up?", which no row
                    on its own can answer. */}
                <span className="ml-auto">
                  <Spark values={sumTrends(rows)} />
                </span>
              </div>
              <ul className="m-0 list-none p-0">
                {rows.map((i) => (
                  <IssueRow key={i.id} issue={i} onHide={() => setHidden((h) => [...h, i.id])} />
                ))}
              </ul>
            </section>
          );
        })
      )}

      {hidden.length ? (
        <div className="mt-3 flex items-center gap-2 border-t border-[var(--line)] pt-2.5 text-[12.5px] text-[var(--muted)]">
          {hidden.length} {hidden.length === 1 ? 'check is' : 'checks are'} hidden
          <button
            type="button"
            onClick={() => setHidden([])}
            className="cursor-pointer border-0 bg-transparent p-0 text-[12.5px] font-medium text-[var(--gold-ink)] hover:underline"
          >
            Show them again
          </button>
        </div>
      ) : null}
    </div>
  );
}
