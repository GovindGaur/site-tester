'use client';

// The SEO tab, as a drill-down in three levels:
//
//   1. the checks that are failing      "3 pages have an empty meta description"
//   2. the pages one check found        the three pages, with status and totals
//   3. one page, and everything on it   summary, plus every issue grouped
//
// Each level replaces the one before it and offers a way back, rather than
// unfolding underneath it. That is the correction this file exists for: the
// first version put the pages inside an accordion on the check, which meant
// three checks open at once pushed everything else off the screen and the list
// you were reading moved while you read it. A drill-down keeps exactly one
// thing on screen and makes "which page?" a place you can go rather than a
// height the row grew by.
//
// Nothing is computed here. Severity, category, wording, counts and the trend
// all arrive from /api/runs/:id/seo and /api/runs/:id/page, so the report
// generators can be given the same grouping later without a second
// implementation of it.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, errorText, send } from '@/lib/api';
import { sparkline } from '@/lib/charts';
import { fmtStamp } from '@/lib/format';
import { Icon } from '@/components/shell/Icons';
import { TestEvidence } from '@/components/Evidence';
import { GuideLink } from '@/components/guide/GuideLink';
import { CrawledPages } from './CrawledPages';
import type {
  CheckUnit,
  ClickupTask,
  CrawledPage,
  CrawledPagesResponse,
  GroupKey,
  PageDetail,
  PageIssueGroup,
  SeoResponse,
  SeoRule,
  SeoSeverity,
} from '@/types';

const SEVERITY_ORDER: SeoSeverity[] = ['critical', 'warning', 'notice'];

const SEVERITY_TEXT: Record<SeoSeverity, string> = {
  critical: 'Critical',
  warning: 'Warnings',
  notice: 'Notices',
};

// The coloured rule down the left of a row and its section underline, matching
// the severity pills used elsewhere on the dashboard: rose for what is broken,
// amber for what is wrong, neutral for what is merely worth knowing.
const SEVERITY_STYLE: Record<SeoSeverity, { bar: string; text: string; border: string }> = {
  critical: { bar: 'bg-[var(--err)]', text: 'text-[var(--err)]', border: 'border-[var(--err)]' },
  warning: { bar: 'bg-[var(--warn)]', text: 'text-[var(--warn)]', border: 'border-[var(--warn)]' },
  notice: { bar: 'bg-[var(--muted)]', text: 'text-[var(--muted)]', border: 'border-[var(--line)]' },
};

const severityStyle = (s: SeoSeverity | null) => SEVERITY_STYLE[s || 'notice'];

/** What a check counts in, with the page-shaped default for a payload that does
 *  not carry one.
 *
 *  The field is not optional in the response — but a browser holding this page
 *  against an API that has not restarted yet gets rules without it, which is
 *  every deployment for the few seconds between the two. Reading `.one` off an
 *  absent unit throws, and that blanks the whole tab rather than one column. The
 *  same hazard is why `clickup` is optional on SeoResponse; this is the same
 *  answer to it. */
const PAGE_UNIT: CheckUnit = { one: 'page', many: 'pages', column: 'Page', perPage: true };

/**
 * What differs between the grouped tabs, which otherwise share every line of
 * this file. The site audit is `seo`; the other three are the Failed pages, JS
 * errors and Accessibility tabs, fed from lib/rulegroups/ on the server.
 *
 * Only the site audit has the Overview, Crawled Pages and Statistics sub-tabs
 * and the crawl header — those describe the crawl, which the other three are a
 * slice of, and repeating them under every tab would be the same facts four
 * times over.
 */
const GROUP_COPY: Record<GroupKey, { what: string; empty: string; footer: string }> = {
  seo: {
    what: 'the site audit',
    empty: 'No audit issues in this version',
    footer:
      'These checks re-run with every crawl. Set a schedule on the site row above to catch title, description and canonical drift as it happens rather than at the next manual run.',
  },
  failed: {
    what: 'the failed pages',
    empty: 'No pages failed to load in this version',
    footer:
      "Grouped by how each page failed. A page the crawler could not reach because its own connection dropped is listed apart from one the site answered with an error — only the second is the site's to fix.",
  },
  js: {
    what: 'the JavaScript errors',
    empty: 'No JavaScript errors in this version',
    footer:
      'Grouped by kind of error, so the same fault logged on many pages is one row. An error this tool does not recognise still gets a row of its own, named after its message.',
  },
  a11y: {
    what: 'the accessibility checks',
    empty: 'No accessibility violations in this version',
    footer:
      'Checked with axe-core against WCAG 2.1 A and AA. Only serious and critical violations are listed; the How to fix link goes to axe-core’s own guidance for each rule.',
  },
};

const groupOf = (d: { group?: GroupKey }): GroupKey => d.group || 'seo';
const unitOf = (r: { unit?: CheckUnit }) => r.unit || PAGE_UNIT;
/** "11 pages", "7 broken images" — a count with the thing it counts. */
const said = (n: number, unit: CheckUnit) => `${n} ${n === 1 ? unit.one : unit.many}`;

/** The imperative sparkline from lib/charts, mounted into a React subtree.
 *  `stroke` carries the severity: a grey line beside a red heading reads as a
 *  different, unrelated measurement. */
function Spark({ values, stroke }: { values: number[]; stroke?: string }) {
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    el.replaceChildren();
    // Under two points there is no line to draw, and an empty 74px gap reads as
    // a rendering fault rather than as "this site has only been run once".
    if (values.length >= 2) {
      el.appendChild(sparkline(values, stroke ? { stroke, dot: stroke } : undefined));
    }
  }, [values, stroke]);
  return <span ref={box} className="inline-flex h-[22px] w-[74px] shrink-0 items-center" aria-hidden />;
}

/* The chips are Tailwind rather than the `.itab` class the rest of the run panel
   uses, and deliberately tighter than it: at `.itab`'s spacing the eleven
   controls in this row came to about 1250px and broke onto a second line on the
   screen it is actually read at. `.itab` is left alone because the run panel's
   own tab row above this one is built from it, and that row is not ours to
   reflow. */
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
      // Never two utilities for one property in a single className — Tailwind
      // emits them in its own order, not the order typed, so the active state
      // is a ternary that yields one or the other.
      className={
        'flex shrink-0 cursor-pointer shadow-none items-center gap-1 rounded-lg border px-2 py-1 text-[12.5px] font-semibold transition-colors ' +
        (on
          ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]'
          : 'border-[var(--line)] bg-[var(--panel)] text-[var(--text)] hover:border-neutral-300 hover:bg-[var(--sunken)]')
      }
    >
      {children}
      {count == null ? null : (
        <span
          className={
            'rounded-full px-1 py-px text-[11px] font-medium tabular-nums ' +
            (on ? 'bg-white/20' : 'bg-[var(--sunken)] text-[var(--muted)]')
          }
        >
          {count}
        </span>
      )}
    </button>
  );
}

/** Close a dropdown on an outside click or Escape. */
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

/** How many area chips are drawn before the ••• overflow takes the rest. */
const VISIBLE_CATEGORIES = 4;

const SEVERITY_HINT: Record<SeoSeverity, string> = {
  critical: 'Broken — fix these first.',
  warning: 'Wrong, but the page still works.',
  notice: 'Worth knowing. Rarely urgent.',
};

/** The line beside each group heading, saying what the severity means in terms
 *  of consequence rather than of label. */
const SEVERITY_BLURB: Record<SeoSeverity, string> = {
  critical: 'High priority blockers that directly impede indexation and ranking',
  warning: 'Important opportunities that impair organic discoverability',
  notice: 'Minor refinements worth picking up when convenient',
};

/** The severity dot on a group heading, and the sparkline stroke on its rows.
 *  Resolved from the stylesheet rather than hard-coded, so the charts follow the
 *  theme the rest of the tab is painted in — `sparkline` builds detached SVG and
 *  cannot use a CSS variable. Falls back to the token's own value during SSR,
 *  where there is no computed style to read. */
const SEVERITY_INK: Record<SeoSeverity, string> = {
  critical: '#e11d48',
  warning: '#d97706',
  notice: '#737373',
};

function useSeverityInk(severity: SeoSeverity) {
  const [ink, setInk] = useState(SEVERITY_INK[severity]);
  useEffect(() => {
    const token = severity === 'critical' ? '--err' : severity === 'warning' ? '--warn' : '--muted';
    const value = getComputedStyle(document.documentElement).getPropertyValue(token).trim();
    if (value) setInk(value);
  }, [severity]);
  return ink;
}

/** The "← back to …" control every level below the first one carries. */
function Back({ children, onClick }: { children: React.ReactNode; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      // A secondary button, matching Diff and Export SEO issues in the header — this
      // was a bare green text link, which read as leftover markup next to the
      // cards around it. It also carried the legacy lime shadow and 8px radius
      // from dashboard.css's global `button` rule: it had no `cursor-pointer`,
      // so the sweep that reset every other button in this file missed it, and
      // a plain link with a coloured shadow behind it is what "messy" meant.
      //
      // `max-w` + `truncate` because level 3 labels this with the rule headline
      // — "5 pages share a title with another page" — and a back control as
      // wide as the sentence it came from dominates the top of the view.
      className="mb-3 inline-flex max-w-[46ch] cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--line)] bg-[var(--panel)] px-2.5 py-1.5 text-[12px] font-medium text-[var(--muted)] shadow-none transition-colors hover:border-neutral-300 hover:bg-[var(--sunken)] hover:text-[var(--text)]"
    >
      <span aria-hidden className="shrink-0 leading-none">
        ←
      </span>
      <span className="truncate">{children}</span>
    </button>
  );
}

const StatusPill = ({ status }: { status: number | null }) =>
  status == null ? null : (
    <span
      className={
        'shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ' +
        (status >= 200 && status < 300
          ? 'bg-emerald-50 text-[var(--ok)]'
          : status >= 300 && status < 400
            ? 'bg-amber-50 text-[var(--warn)]'
            : 'bg-rose-50 text-[var(--err)]')
      }
    >
      {status}
    </span>
  );

/** A dot, then the count. The dot is the thing the eye catches scanning a column
 *  of cards — most of which have nothing in this position at all. */
const NewPill = ({ n }: { n: number }) =>
  n > 0 ? (
    <span className="flex shrink-0 items-center gap-1.5 text-[11.5px] font-medium text-[var(--err)] tabular-nums">
      <span className="size-1.5 rounded-full bg-[var(--err)]" aria-hidden />
      {n} new {n === 1 ? 'issue' : 'issues'}
    </span>
  ) : null;

/* ---------------- Level 1: the checks that are failing ---------------- */

/** One failing check.
 *
 *  The whole row used to be a single <button> that drilled down. It cannot stay
 *  one: "How to fix" is a second control, and a button inside a button is
 *  invalid markup that browsers resolve by dropping the inner one. So the row is
 *  a div with two buttons in it — the headline still opens the pages this check
 *  found, and "How to fix" expands the advice in place.
 *
 *  Expanding in place rather than drilling down is the point: "is this worth my
 *  afternoon?" is the question the row provokes, and making the answer cost a
 *  page change is what stopped anybody asking it. */
/** The severity, as a pill. Load-bearing now the table is flat: with no heading
 *  per severity group, this cell is the only thing saying how bad a row is. */
function SeverityPill({ s }: { s: SeoSeverity }) {
  const tint: Record<SeoSeverity, string> = {
    critical: 'bg-rose-50 text-[var(--err)] border-rose-200',
    warning: 'bg-amber-50 text-[var(--warn)] border-amber-200',
    notice: 'bg-sky-50 text-sky-700 border-sky-200',
  };
  return (
    <span
      className={
        'inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ' +
        tint[s]
      }
    >
      <span className={'size-1.5 rounded-full ' + SEVERITY_STYLE[s].bar} aria-hidden />
      {SEVERITY_TEXT[s]}
    </span>
  );
}

/** The card every section of this tab is built from: a tinted header bar with a
 *  title and an optional count, and a body.
 *
 *  Exported because Crawled Pages lives in its own file and has to be the same
 *  card — the tab looked like several screens stitched together when each view
 *  drew its own frame, or none.
 *
 *  `flush` for a body that is a table: the table draws its own cell padding, and
 *  a padded body inset it from the header bar above it by a few pixels, which is
 *  visible and looks like a mistake. */
export function Panel({
  title,
  count,
  right,
  flush = false,
  children,
}: {
  title: React.ReactNode;
  count?: number | null;
  /** Anything to sit at the right of the header bar — a note, a control. */
  right?: React.ReactNode;
  flush?: boolean;
  children: React.ReactNode;
}) {
  return (
    <section className="mb-3 overflow-hidden rounded-xl border border-[var(--line)] bg-[var(--panel)]">
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[var(--line)] bg-[var(--sunken)] px-4 py-2.5">
        <div className="flex items-baseline gap-2">
          <span className="text-[12px] font-semibold text-[var(--text)]">{title}</span>
          {count == null ? null : (
            <span className="text-[11.5px] text-[var(--muted)] tabular-nums">({count})</span>
          )}
        </div>
        {right}
      </div>
      <div className={flush ? '' : 'px-4 py-3'}>{children}</div>
    </section>
  );
}

/** NEW / STILL OPEN / FIXED, as a pill.
 *
 *  Replaces the legacy `.istate` classes from dashboard.css. Those still work,
 *  but they are a different shape and weight from the severity pills beside
 *  them, and two pill styles a column apart is exactly what made the drill-down
 *  read as an older screen than the list it was reached from. */
function StatePill({ state }: { state: 'new' | 'open' | 'fixed' }) {
  const look: Record<typeof state, [string, string]> = {
    new: ['bg-rose-50 text-[var(--err)] border-rose-200', 'New'],
    open: ['bg-amber-50 text-[var(--warn)] border-amber-200', 'Still open'],
    fixed: ['bg-emerald-50 text-[var(--ok)] border-emerald-200', 'Fixed'],
  };
  const [tint, label] = look[state];
  return (
    <span
      className={
        'inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[10.5px] font-semibold ' +
        tint
      }
    >
      {label}
    </span>
  );
}

/** Send this check to ClickUp as a task — the row-level action Semrush spells
 *  "Send to…".
 *
 *  Three states and no menu. Semrush offers a destination list because it
 *  integrates with four trackers; this integrates with one, so a menu would be a
 *  click in front of the only thing behind it.
 *
 *  Once sent it becomes a link and never offers to send again. The server
 *  enforces that too — the mapping table is keyed on site and rule — but the row
 *  should not offer an action that is going to be refused, and "Sent ✓" is also
 *  the answer to "did anyone already raise this?", which is worth having on the
 *  row whether or not you were the one who clicked it. */
function SendToClickup({
  runId,
  rule,
  sent,
  configured,
  onSent,
  onUnsent,
}: {
  runId: number;
  rule: SeoRule;
  sent: ClickupTask | undefined;
  configured: boolean;
  onSent: (task: ClickupTask) => void;
  onUnsent: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const endpoint = '/api/runs/' + runId + '/seo/' + encodeURIComponent(rule.id) + '/clickup';

  // Forget the filing so the check can be sent again.
  //
  // This is not hypothetical tidying: a task deleted in ClickUp leaves the row
  // here pointing at a link that 404s, and without this the only way back is a
  // DELETE against the database. It happened within an hour of the feature
  // existing — a task filed by mistake, deleted in ClickUp, and the row still
  // saying "Sent" at a task that was gone.
  //
  // The ClickUp task is never touched, only the pointer to it. Deleting
  // somebody's ticket because they clicked an undo on a different screen is not
  // a thing this should be able to do.
  //
  // The confirm is not politeness either. Clicked by mistake on a task that was
  // alive, this silently forgot it and the next Send made a duplicate ticket —
  // so the server now answers 409 when the task still exists, and this is where
  // that becomes a question rather than an accident. Only the second, deliberate
  // call carries force.
  async function unfile(force = false) {
    setBusy(true);
    setError('');
    try {
      await send(endpoint + (force ? '?force=1' : ''), 'DELETE');
      onUnsent();
    } catch (e) {
      const text = errorText(e);
      if (!force && /still exists/.test(text)) {
        // eslint-disable-next-line no-alert
        if (window.confirm(text + '\n\nForget it anyway?')) {
          await unfile(true);
          return;
        }
        setError('');
      } else {
        setError(text);
      }
    } finally {
      setBusy(false);
    }
  }

  if (sent) {
    return (
      <span className="inline-flex shrink-0 flex-col items-end gap-0.5">
        <span className="inline-flex items-center gap-0.5">
          {sent.url ? (
            <a
              href={sent.url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[12px] font-medium text-[var(--ok)] no-underline transition-colors hover:bg-[var(--sunken)]"
              title="Open the ClickUp task for this check"
            >
              <span aria-hidden>✓</span> Sent
            </a>
          ) : (
            <span className="px-2 py-1 text-[12px] font-medium text-[var(--ok)]">✓ Sent</span>
          )}
          {/* Deliberately quiet — it only appears on hover of the row, because it
              undoes something and should not sit at the same weight as the link
              to the thing it undoes. */}
          <button
            type="button"
            onClick={() => unfile()}
            disabled={busy}
            aria-label={'Forget the ClickUp task for: ' + rule.headline}
            title="Forget this filing so the check can be sent again. The ClickUp task is not deleted — and if it still exists, this will ask first."
            className="cursor-pointer shadow-none rounded-md border-0 bg-transparent px-1 py-0.5 text-[13px] leading-none text-[var(--muted)] opacity-0 transition-opacity group-hover:opacity-100 hover:text-[var(--err)] focus:opacity-100 disabled:cursor-default"
          >
            {busy ? '…' : '×'}
          </button>
        </span>
        {/* The send worked, so this is amber rather than red — but a ticket
            whose page list did not arrive is worth saying out loud, because the
            description now points at a sheet instead of listing them. */}
        {sent.sheetError ? (
          <span className="max-w-[280px] text-right text-[11px] leading-[1.4] text-[var(--warn)]">
            {sent.sheetError}
          </span>
        ) : null}
        {error ? (
          <span className="max-w-[260px] text-right text-[11px] leading-[1.4] text-[var(--err)]">
            {error}
          </span>
        ) : null}
      </span>
    );
  }

  // Not configured is said on the button rather than by hiding it. A missing
  // button is indistinguishable from a feature that does not exist, and the
  // person looking at this row is often not the person who can set the token —
  // so the disabled state is what tells them there is something to ask for.
  if (!configured) {
    return (
      <span
        className="shrink-0 cursor-default px-2 py-1 text-[12px] text-[var(--muted)] opacity-70"
        title="No ClickUp token or list is configured — a super admin can set both under Administration → Settings."
      >
        ClickUp not set up
      </span>
    );
  }

  async function fileTask() {
    setBusy(true);
    setError('');
    try {
      const task = await send<ClickupTask>(endpoint, 'POST');
      onSent(task);
    } catch (e) {
      // Kept on the row rather than thrown into a toast: the message names which
      // of the token, the list or ClickUp itself is wrong, and it is useless
      // three seconds later next to a row you can no longer identify.
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="inline-flex shrink-0 flex-col items-end gap-0.5">
      <button
        type="button"
        onClick={fileTask}
        disabled={busy}
        aria-label={'Send to ClickUp: ' + rule.headline}
        className="inline-flex cursor-pointer shadow-none items-center gap-1 rounded-md border-0 bg-[var(--sunken)] px-2.5 py-1 text-[12px] font-medium text-[var(--text)] transition-colors hover:bg-neutral-200 disabled:cursor-default disabled:opacity-60"
      >
        <span aria-hidden>↗</span>
        {busy ? 'Sending…' : 'Send to ClickUp'}
      </button>
      {error ? (
        <span className="max-w-[260px] text-right text-[11px] leading-[1.4] text-[var(--err)]">
          {error}
        </span>
      ) : null}
    </span>
  );
}

/** One failing check, as a row of the issues table.
 *
 *  Was a card. The table came from the design the user asked for, and it earns
 *  its place: the card showed neither the severity (it was in the group heading
 *  above) nor how much of the site a check touches. Both are columns now, so a
 *  row answers "how bad, and how widespread" without the reader holding a
 *  heading in their head while they scroll. */
function RuleRow({
  rule,
  crawled,
  onOpen,
  runId,
  sent,
  clickupReady,
  showClickup,
  onSent,
  onUnsent,
}: {
  rule: SeoRule;
  /** Pages crawled, for the share-of-site percentage. Null on a pruned run. */
  crawled: number | null;
  onOpen: () => void;
  runId: number;
  sent: ClickupTask | undefined;
  clickupReady: boolean;
  /** False on the tabs that cannot send to ClickUp yet, where the button is
   *  left out rather than shown as "not configured" — which would send somebody
   *  to Settings to fix something settings cannot fix. */
  showClickup: boolean;
  onSent: (task: ClickupTask) => void;
  onUnsent: () => void;
}) {
  const [showFix, setShowFix] = useState(false);
  const closeFix = useCallback(() => setShowFix(false), []);
  const fixRef = useDismiss(closeFix);
  const ink = useSeverityInk(rule.severity);
  const hasAdvice = !!rule.fix;
  // Share of the crawl, measured in pages — so it is only computable for a check
  // whose findings are pages. Counting 12 broken images against 50 crawled pages
  // would print a percentage of two different things, and on a gallery page it
  // can exceed 100%.
  const pages = rule.pageCount;
  const share = pages != null && crawled && crawled > 0 ? (pages / crawled) * 100 : null;

  return (
    <tr className="group align-top transition-colors hover:bg-[var(--sunken)]">
      <td className="border-b border-[var(--line)] py-3 pr-3 pl-4">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {/* The headline is the way in to the pages behind the check. */}
          <button
            type="button"
            onClick={onOpen}
            className="cursor-pointer shadow-none border-0 bg-transparent p-0 text-left text-[13px] font-semibold text-[var(--text)] underline decoration-[var(--line)] decoration-from-font underline-offset-[3px] group-hover:decoration-[var(--gold-ink)]"
          >
            {rule.headline}
          </button>
          {/* The area, as a chip — it is a label on the check, and set as plain
              text at this size it read as part of the sentence. */}
          <span className="shrink-0 rounded-md bg-[var(--sunken)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--muted)]">
            {rule.category}
          </span>
          {rule.fixedCount > 0 ? (
            <span className="shrink-0 text-[11px] font-medium text-[var(--ok)]">
              {rule.fixedCount} fixed
            </span>
          ) : null}
          {/* The advice opens as a popup over the table rather than as a block
              that pushes it down — the same reason the drill-down in this file
              exists: the list you are reading must not move while you read it.

              One column, not two. "About the issue" used to be the left half of
              this popup and is the explanation line on the row itself; printing
              it twice, a centimetre apart, made the popup look like it had
              failed to load the half that mattered.

              Absolutely positioned, which works only because `.panel`
              deliberately has no `overflow: hidden` — see the note by that rule
              in dashboard.css, which records the menu that got clipped when it
              did. */}
          {hasAdvice ? (
            <span className="relative inline-flex shrink-0" ref={fixRef}>
              <button
                type="button"
                onClick={() => setShowFix((v) => !v)}
                aria-expanded={showFix}
                aria-haspopup="dialog"
                className="inline-flex cursor-pointer shadow-none items-center gap-0.5 border-0 bg-transparent p-0 text-[12px] font-medium text-[var(--gold-ink)] hover:underline"
              >
                How to fix
                <span aria-hidden className="text-[10px]">
                  ↗
                </span>
              </button>
              {showFix ? (
                <div
                  role="dialog"
                  aria-label={'How to fix: ' + rule.headline}
                  className="absolute top-full left-0 z-30 mt-1.5 w-[min(620px,60vw)] rounded-xl border border-[var(--line)] bg-emerald-50 px-4 py-3.5 text-left shadow-xl"
                >
                  <h5 className="m-0 mb-1.5 text-[12.5px] font-semibold text-[var(--text)]">
                    How to fix
                  </h5>
                  <p className="m-0 text-[12.5px] leading-[1.55] text-[var(--text)]">{rule.fix}</p>
                  {/* Read defensively, like `unit`: an API older than this
                      bundle sends no fixUrl, and the popup is complete without
                      it. */}
                  {rule.fixUrl ? (
                    <a
                      href={rule.fixUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mt-2 inline-flex items-center gap-0.5 text-[12.5px] font-medium text-[var(--gold-ink)] hover:underline"
                    >
                      Full guidance
                      <span aria-hidden className="text-[10px]">
                        ↗
                      </span>
                    </a>
                  ) : null}
                </div>
              ) : null}
            </span>
          ) : null}
        </div>

        {/* Why it matters, on the row rather than one click away. It is the
            sentence that decides whether the row is worth an afternoon, and
            behind a popup nobody read it. */}
        {rule.why ? (
          <p className="m-0 mt-0.5 max-w-[92ch] text-[12px] leading-[1.5] text-[var(--muted)]">
            {rule.why}
          </p>
        ) : null}
      </td>

      <td className="border-b border-[var(--line)] py-3 pr-3 whitespace-nowrap">
        <SeverityPill s={rule.severity} />
      </td>

      <td className="border-b border-[var(--line)] py-3 pr-3 whitespace-nowrap">
        <span className="text-[12.5px] font-medium text-[var(--text)] tabular-nums">
          {said(rule.count, unitOf(rule))}
        </span>
        {/* Share of the crawl, because "8 pages" means something different on a
            30-page site than on a 20,000-page one. Omitted rather than guessed
            when the crawl size is unknown. */}
        {share != null ? (
          <span className="ml-1.5 text-[11px] text-[var(--muted)] tabular-nums">
            ({share.toFixed(1)}%)
          </span>
        ) : null}
        {/* The second number, on the checks where it is a different number: 12
            broken images might be 7 pages, and the difference is the difference
            between twelve fixes and one template. Left off where the two agree,
            which is every page-keyed check. */}
        {pages != null && pages !== rule.count ? (
          <div className="mt-0.5 text-[11px] text-[var(--muted)] tabular-nums">
            on {pages} {pages === 1 ? 'page' : 'pages'}
          </div>
        ) : null}
      </td>

      <td className="border-b border-[var(--line)] py-3 pr-3 whitespace-nowrap">
        <div className="flex items-center gap-2">
          {rule.newCount > 0 ? (
            <span className="inline-flex items-center gap-0.5 text-[11.5px] font-medium text-[var(--err)] tabular-nums">
              <span aria-hidden>↑</span>
              {rule.newCount} new
            </span>
          ) : (
            // Said rather than left blank: an empty cell reads as missing data,
            // and "this check did not move" is a finding in its own right.
            <span className="text-[11.5px] text-[var(--muted)]">Unchanged</span>
          )}
          <Spark values={rule.trend.map((t) => t.count)} stroke={ink} />
        </div>
      </td>

      <td className="border-b border-[var(--line)] py-3 pr-3 text-[12px] text-[var(--muted)]">
        {/* An em-dash, not a guess: an unclassified rule is one the catalogue
            has never heard of, so no consequence has been written for it. */}
        {rule.impact || <span aria-label="No impact recorded">—</span>}
      </td>

      <td className="border-b border-[var(--line)] py-3 pr-4 text-right whitespace-nowrap">
        <div className="flex items-center justify-end gap-1.5">
          {showClickup ? (
            <SendToClickup
              runId={runId}
              rule={rule}
              sent={sent}
              configured={clickupReady}
              onSent={onSent}
              onUnsent={onUnsent}
            />
          ) : null}
          <button
            type="button"
            onClick={onOpen}
            className="cursor-pointer shadow-none rounded-md border-0 bg-[var(--sunken)] px-2.5 py-1 text-[12px] font-medium text-[var(--text)] transition-colors hover:bg-neutral-200"
          >
            View URLs
          </button>
          <button
            type="button"
            onClick={onOpen}
            aria-label={'Open ' + rule.headline}
            className="cursor-pointer shadow-none rounded-md border-0 bg-transparent px-1 py-0.5 text-[15px] leading-none text-[var(--muted)] transition-colors hover:text-[var(--text)]"
          >
            ›
          </button>
        </div>
      </td>
    </tr>
  );
}

/** The headline card: the state of the audit in one read.
 *
 *  Every number here is a count of findings the crawl actually produced. A
 *  0–100 score used to sit alongside them and was removed — see the note where
 *  the counters are rendered. */
function SummaryCard({ d }: { d: SeoResponse }) {
  const totalNew = d.rules.reduce((n, r) => n + r.newCount, 0);

  // Only when both ends are recorded. A run that never finished has no
  // duration, and computing one from `now` would grow every time you looked.
  const duration = (() => {
    if (!d.startedAt || !d.finishedAt) return null;
    const ms = new Date(d.finishedAt).getTime() - new Date(d.startedAt).getTime();
    if (!Number.isFinite(ms) || ms <= 0) return null;
    return ms < 60000 ? (ms / 1000).toFixed(1) + 's' : Math.round(ms / 60000) + ' min';
  })();

  const Counter = ({ n, label, tone }: { n: number; label: string; tone: string }) => (
    <div className="px-3 text-center">
      <div className={'text-[15px] leading-none font-bold tabular-nums ' + tone}>{n}</div>
      <div className="mt-1 text-[10px] font-semibold tracking-wider text-[var(--muted)] uppercase">
        {label}
      </div>
    </div>
  );

  return (
    <section className="mb-3 flex flex-col gap-4 rounded-xl border border-[var(--line)] bg-[var(--panel)] p-4 lg:flex-row lg:items-center lg:justify-between">
      <div className="max-w-2xl">
        <div className="mb-1 inline-flex items-center gap-2">
          <span className="h-2 w-2 rounded-full bg-[var(--warn)]" aria-hidden />
          <span className="text-[10.5px] font-semibold tracking-wider text-[var(--warn)] uppercase">
            Audit status
          </span>
        </div>
        <h3 className="m-0 flex flex-wrap items-center gap-x-2 gap-y-1 text-[16px] leading-snug font-bold tracking-tight text-[var(--text)]">
          <span>
            {/* Not "SEO checks" any more: broken images and dead outbound links
                are in this list too, and calling a missing image file an SEO
                fault is how a client ends up querying the number. */}
            <span className="text-[var(--err)]">
              {d.counts.rules} {d.counts.rules === 1 ? 'check' : 'checks'}
            </span>{' '}
            {d.counts.rules === 1 ? 'is' : 'are'} failing across {d.counts.pages}{' '}
            {d.counts.pages === 1 ? 'page' : 'pages'}
            {d.pagesCrawled
              ? ` of ${d.pagesCrawled} ${d.pagesScope === 'checked' ? 'checked' : 'crawled'}`
              : ''}
          </span>
          {d.previousVersion ? (
            <span className="rounded border border-[var(--line)] bg-[var(--sunken)] px-2 py-0.5 text-[11px] font-medium text-[var(--muted)]">
              vs v{d.previousVersion}
            </span>
          ) : null}
        </h3>
        <p className="mt-1.5 mb-0 text-[12.5px] leading-relaxed text-[var(--muted)]">
          {duration ? <>Crawl finished in {duration}. </> : null}
          {/* Only against a previous version. On a site's first run every issue
              counts as new, and the sentence read "16 new issues since v." */}
          {totalNew > 0 && d.previousVersion ? (
            <>
              <b className="font-semibold text-[var(--text)]">{totalNew}</b> new{' '}
              {totalNew === 1 ? 'issue' : 'issues'} since v{d.previousVersion}.
            </>
          ) : d.previousVersion ? (
            <>Nothing new since v{d.previousVersion}.</>
          ) : null}{' '}
          {d.counts.fixed > 0 ? (
            <>
              <b className="font-semibold text-[var(--ok)]">{d.counts.fixed}</b> fixed.
            </>
          ) : null}
        </p>
      </div>

      {/* A 0–100 health score sat here, with a ring and a delta against the
          previous version. Removed on purpose.

          It measured the rule set as much as the site. Adding eighteen checks
          took the same unchanged crawl from 65 to 36 "Poor" — a number that
          moved because the tool started looking harder, not because anything
          got worse, and a client reading it would have been told their site had
          collapsed in a week. The counts below cannot do that: each one is a
          number of real findings they can open and act on.

          If it comes back it needs a baseline per rule, so a newly-added check
          cannot retroactively sink a score for faults it simply never looked
          for before. */}
      <div className="flex shrink-0 items-center divide-x divide-[var(--line)] rounded-lg border border-[var(--line)] bg-[var(--sunken)] py-2">
        <Counter n={d.counts.critical} label="Critical" tone="text-[var(--err)]" />
        <Counter n={d.counts.warning} label="Warnings" tone="text-[var(--warn)]" />
        <Counter n={d.counts.notice} label="Notices" tone="text-[var(--muted)]" />
      </div>
    </section>
  );
}

/** How the issue table is ordered. Severity first by default, because "what do
 *  I fix next?" is the question the table is opened with. */
type IssueSort = 'severity' | 'pages' | 'new';

const SORT_LABEL: Record<IssueSort, string> = {
  severity: 'Severity',
  // Not "Affected pages": the rows are not all counted in pages any more.
  pages: 'How much is affected',
  new: 'New issues',
};

function IssuesView({
  d,
  runId,
  onOpenRule,
}: {
  d: SeoResponse;
  runId: number;
  onOpenRule: (rule: SeoRule) => void;
}) {
  // Optional on purpose, and not because the field might be missing from a
  // response this version produces. A browser holding the new page against an
  // API that has not restarted yet gets no `clickup` at all — which is every
  // deployment for the few seconds between the two, and was the whole SEO tab
  // failing to render rather than one button being absent.
  const filed = d.clickup ? d.clickup.sent : {};
  const clickupReady = !!d.clickup && d.clickup.configured;

  // What has been filed, seeded from the response and then kept here. Held
  // locally rather than refetched after each click: the whole SEO payload is a
  // large thing to ask for again to learn one rule's task id, and the row that
  // was clicked is the only one that changed.
  const [sent, setSent] = useState<Record<string, ClickupTask>>(filed);

  // A newer response wins — reopening the tab, or switching version, must not
  // keep showing what an older run had filed.
  useEffect(() => {
    setSent(filed);
  }, [filed]);
  const [severity, setSeverity] = useState<SeoSeverity | 'all'>('all');
  const [category, setCategory] = useState<string>('all');
  const [triggered, setTriggered] = useState<'issues' | 'new'>('issues');
  const [query, setQuery] = useState('');
  const [overflow, setOverflow] = useState(false);
  const [sort, setSort] = useState<IssueSort>('severity');
  const [sortOpen, setSortOpen] = useState(false);
  const closeOverflow = useCallback(() => setOverflow(false), []);
  const closeSort = useCallback(() => setSortOpen(false), []);
  const overflowRef = useDismiss(closeOverflow);
  const sortRef = useDismiss(closeSort);

  // Searching matches the headline and the affected URLs both, because "which
  // check is failing?" and "what is wrong with this page?" are the two ways
  // anybody arrives here.
  const q = query.trim().toLowerCase();
  const filtered = d.rules.filter((r) => {
    if (severity !== 'all' && r.severity !== severity) return false;
    if (category !== 'all' && r.category !== category) return false;
    if (triggered === 'new' && !r.newCount) return false;
    if (!q) return true;
    return (
      r.headline.toLowerCase().includes(q) ||
      r.category.toLowerCase().includes(q) ||
      r.id.includes(q) ||
      r.pages.some((p) => (p.url || '').toLowerCase().includes(q))
    );
  });

  // The table is flat now rather than split into a section per severity, so the
  // ordering has to carry what the section headings used to: worst first.
  // Ties settle on the rule id so the order cannot reshuffle between renders of
  // identical data.
  const rank = (r: SeoRule) => SEVERITY_ORDER.indexOf(r.severity);
  const shown = [...filtered].sort((a, b) => {
    const by =
      sort === 'pages'
        ? b.count - a.count
        : sort === 'new'
          ? b.newCount - a.newCount
          : rank(a) - rank(b) || b.count - a.count;
    return by || a.id.localeCompare(b.id);
  });

  const withNew = d.rules.filter((r) => r.newCount).length;
  const perCategory = (c: string) => d.rules.filter((r) => r.category === c).length;
  // Past four areas the chips stop fitting, so the rest go behind •••. A site
  // with four or fewer never sees the button.
  const visibleCats = d.categories.slice(0, VISIBLE_CATEGORIES);
  const restCats = d.categories.slice(VISIBLE_CATEGORIES);
  // An area chosen from the ••• menu has to stay legible once the menu closes,
  // so the button takes its name instead of the dots.
  const restActive = restCats.includes(category);

  return (
    <div>
      <SummaryCard d={d} />

      {/* ---- The filter row ----
          This was three rows: severities, the two "triggered" chips pushed to
          the far end by an `ml-auto`, and the areas underneath. One row now,
          built as two groups rather than one long list — because it wraps, and
          left to a single flex row the break lands wherever it happens to fit,
          with the last chip stranded on a line of its own by that `ml-auto`.
          Grouped, it either fits on one line or breaks between the two things
          it filters by. */}
      <div className="mb-3 flex flex-wrap items-center gap-x-2 gap-y-2">
        <div className="flex flex-wrap items-center gap-1">
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            // Short placeholder and a narrow box because this row is measured:
            // the two chip groups came to 1304px against the 1260 available and
            // wrapped. The aria-label carries what the placeholder no longer
            // has room to say.
            placeholder="Search…"
            aria-label="Search checks and pages"
            className="form-input h-[30px] w-[120px] rounded-lg border border-[var(--line)] bg-[var(--panel)] px-2.5 text-[12.5px] text-[var(--text)]"
          />

          {d.categories.length > 1 ? (
            <>
              <Chip
                on={category === 'all'}
                onClick={() => setCategory('all')}
                count={d.counts.rules}
              >
                Every area
              </Chip>
              {visibleCats.map((c) => (
                <Chip
                  key={c}
                  on={category === c}
                  onClick={() => setCategory(c)}
                  count={perCategory(c)}
                >
                  {c}
                </Chip>
              ))}
              {restCats.length ? (
                <div className="relative shrink-0" ref={overflowRef}>
                  <button
                    type="button"
                    onClick={() => setOverflow((v) => !v)}
                    aria-expanded={overflow}
                    aria-haspopup="menu"
                    aria-label="More areas"
                    className={
                      'flex cursor-pointer shadow-none items-center gap-1 rounded-lg border px-2 py-1 text-[12.5px] font-semibold transition-colors ' +
                      (restActive
                        ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]'
                        : 'border-[var(--line)] bg-[var(--panel)] text-[var(--text)] hover:border-neutral-300 hover:bg-[var(--sunken)]')
                    }
                  >
                    {restActive ? category : '•••'}
                    {restActive ? (
                      <span className="rounded-full bg-white/20 px-1 py-px text-[11px] font-medium tabular-nums">
                        {perCategory(category)}
                      </span>
                    ) : null}
                  </button>
                  {overflow ? (
                    <div
                      role="menu"
                      className="absolute top-full left-0 z-20 mt-1 w-[210px] rounded-lg border border-[var(--line)] bg-[var(--panel)] py-1 shadow-lg"
                    >
                      {restCats.map((c) => (
                        <button
                          key={c}
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setCategory(c);
                            setOverflow(false);
                          }}
                          className="flex w-full cursor-pointer shadow-none items-center justify-between gap-3 border-0 bg-transparent px-3 py-1.5 text-left text-[12.5px] text-[var(--text)] hover:bg-[var(--sunken)]"
                        >
                          {c}
                          <span className="text-[11px] text-[var(--muted)] tabular-nums">
                            {perCategory(c)}
                          </span>
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-1">
          {/* A hairline between the two groups. They filter different things and
              the row reads as one long list of nine without it. */}
          <span className="mr-1 hidden h-5 w-px shrink-0 bg-[var(--line)] sm:block" aria-hidden />

          <Chip on={severity === 'all'} onClick={() => setSeverity('all')} count={d.counts.rules}>
            All
          </Chip>
          {SEVERITY_ORDER.filter((s) => d.counts[s] > 0).map((s) => (
            <Chip
              key={s}
              on={severity === s}
              onClick={() => setSeverity(s)}
              count={d.counts[s]}
            >
              {SEVERITY_TEXT[s]}
            </Chip>
          ))}

          {/* Semrush's "Triggered checks". Only offered when some checks are new
              and some are not — otherwise it is a filter with one outcome. */}
          {withNew > 0 && withNew < d.counts.rules ? (
            <>
              <Chip
                on={triggered === 'issues'}
                onClick={() => setTriggered('issues')}
                count={d.counts.rules}
              >
                With issues
              </Chip>
              <Chip
                on={triggered === 'new'}
                onClick={() => setTriggered('new')}
                count={withNew}
              >
                With new issues
              </Chip>
            </>
          ) : null}
        </div>
      </div>

      {/* One table, sorted, rather than a section per severity. The severity is
          a column now — see SeverityPill, which is what carries the weighting
          the group headings used to. */}
      <section className="overflow-hidden rounded-xl border border-[var(--line)] bg-[var(--panel)]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--line)] bg-[var(--sunken)] px-4 py-2.5">
          <div className="flex items-baseline gap-2">
            <span className="text-[12px] font-semibold text-[var(--text)]">Detected issues</span>
            <span className="text-[11.5px] text-[var(--muted)] tabular-nums">
              ({shown.length} {shown.length === 1 ? 'check' : 'checks'}
              {shown.length === d.rules.length ? '' : ' matching filters'})
            </span>
          </div>
          <div className="relative" ref={sortRef}>
            <button
              type="button"
              onClick={() => setSortOpen((v) => !v)}
              aria-expanded={sortOpen}
              aria-haspopup="menu"
              className="inline-flex cursor-pointer shadow-none items-center gap-1 border-0 bg-transparent p-0 text-[11.5px] text-[var(--muted)] hover:text-[var(--text)]"
            >
              Sort by:
              <span className="font-semibold text-[var(--text)]">{SORT_LABEL[sort]}</span>
              <span aria-hidden className="text-[9px]">
                ▼
              </span>
            </button>
            {sortOpen ? (
              <div
                role="menu"
                className="absolute top-full right-0 z-20 mt-1 w-[168px] rounded-lg border border-[var(--line)] bg-[var(--panel)] py-1 shadow-lg"
              >
                {(Object.keys(SORT_LABEL) as IssueSort[]).map((k) => (
                  <button
                    key={k}
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setSort(k);
                      setSortOpen(false);
                    }}
                    className={
                      'block w-full cursor-pointer shadow-none border-0 bg-transparent px-3 py-1.5 text-left text-[12.5px] hover:bg-[var(--sunken)] ' +
                      (k === sort ? 'font-semibold text-[var(--text)]' : 'text-[var(--muted)]')
                    }
                  >
                    {SORT_LABEL[k]}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        </div>

        {!shown.length ? (
          <div className="muted px-4 py-4 text-[12.5px]">Nothing matches that filter.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left">
              <thead>
                <tr className="text-[10.5px] font-semibold tracking-wider text-[var(--muted)] uppercase">
                  <th className="border-b border-[var(--line)] py-2 pr-3 pl-4 font-semibold">
                    Issue &amp; area
                  </th>
                  <th className="w-[110px] border-b border-[var(--line)] py-2 pr-3 font-semibold">
                    Severity
                  </th>
                  {/* "Affected", not "Affected pages" — the column now counts
                      pages, images or links depending on the row, and each one
                      says which beside its number. */}
                  <th className="w-[140px] border-b border-[var(--line)] py-2 pr-3 font-semibold">
                    Affected
                  </th>
                  <th className="w-[170px] border-b border-[var(--line)] py-2 pr-3 font-semibold">
                    {d.previousVersion ? `Change vs v${d.previousVersion}` : 'Trend'}
                  </th>
                  <th className="w-[190px] border-b border-[var(--line)] py-2 pr-3 font-semibold">
                    Impact
                  </th>
                  {/* Wider than it was: the Send to ClickUp button sits beside
                      View URLs, and at 140px the two wrapped onto separate
                      lines and made every row taller. */}
                  <th className="w-[290px] border-b border-[var(--line)] py-2 pr-4 text-right font-semibold">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => (
                  <RuleRow
                    key={r.id}
                    rule={r}
                    crawled={d.pagesCrawled}
                    onOpen={() => onOpenRule(r)}
                    runId={runId}
                    sent={sent[r.id]}
                    clickupReady={clickupReady}
                    showClickup={groupOf(d) === 'seo'}
                    onSent={(task) => setSent((s) => ({ ...s, [r.id]: task }))}
                    onUnsent={() =>
                      setSent((s) => {
                        const next = { ...s };
                        delete next[r.id];
                        return next;
                      })
                    }
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>


      {/* Fixed checks are history rather than work, so they sit at the bottom
          folded away — but they do belong here: "did my change land?" is asked
          of this tab as often as "what is broken?". */}
      {d.fixed.length ? (
        <details className="mt-3 border-t border-[var(--line)] pt-2">
          <summary className="cursor-pointer shadow-none text-[12px] text-[var(--ok)]">
            {d.fixed.length} {d.fixed.length === 1 ? 'check' : 'checks'} fixed since v
            {d.previousVersion}
          </summary>
          <ul className="ilist m-0 mt-1.5 list-none p-0">
            {d.fixed.map((f) => (
              <li key={f.id} className="text-[12.5px]">
                <span className="istate ifixed">FIXED</span> {f.headline}
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      {/* The footer strip from the design. It carries the one thing there that
          this app can actually act on — scheduling — and not the two buttons
          beside it: there is no PDF export (the run row above offers Excel and
          Google Sheets) and nothing auto-fixes anything. A button that cannot do
          what it says is worse than a missing button. */}
      <div className="mt-3.5 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-[var(--line)] bg-[var(--sunken)] px-3.5 py-2.5">
        <span className="shrink-0 text-[var(--muted)]" aria-hidden>
          <Icon name="info" className="size-4" />
        </span>
        <span className="min-w-0 flex-1 text-[12px] text-[var(--muted)]">
          {GROUP_COPY[groupOf(d)].footer}
        </span>
      </div>

      {/* The design's footer. Two facts, both real: this app's own version — it
          is the engine, so inventing a separate build number for it would be a
          string nobody could trace — and what the hostname resolves to.
          "Resolves to", present tense, because nothing captured an address at
          crawl time; printing today's answer under a past-tense heading would
          be a claim about a crawl that never made it. */}
      {d.engineVersion || d.host ? (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-1 text-[11px] text-[var(--muted)]">
          <span>
            Simul Digital crawler
            {d.engineVersion ? <> · engine v{d.engineVersion}</> : null}
          </span>
          {d.host ? (
            <span>
              {d.host.host} resolves to{' '}
              <code className="font-mono text-[var(--text)]">{d.host.address}</code>
              <span className="text-[var(--muted)]"> (IPv{d.host.family}, looked up just now)</span>
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/* ---------------- Level 2: the pages one check found ---------------- */

function RuleView({
  rule,
  onBack,
  onOpenPage,
}: {
  rule: SeoRule;
  onBack: () => void;
  onOpenPage: (url: string) => void;
}) {
  const fresh = rule.pages.filter((p) => p.state === 'new').length;
  return (
    <div>
      <Back onClick={onBack}>All checks</Back>

      {/* The check itself, as the same card the issues list is built from — the
          severity pill, the area chip and the impact all say here exactly what
          they said on the row that was clicked, so arriving on this level does
          not feel like arriving in a different product. Upper-case headline and
          bare paragraphs were what made it read as the older screen. */}
      <section className="mb-3 rounded-xl border border-[var(--line)] bg-[var(--panel)] p-4">
        <div className="mb-1.5 flex flex-wrap items-center gap-2">
          <SeverityPill s={rule.severity} />
          <span className="rounded-md bg-[var(--sunken)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--muted)]">
            {rule.category}
          </span>
          {rule.newCount > 0 ? (
            <span className="inline-flex items-center gap-0.5 text-[11.5px] font-medium text-[var(--err)] tabular-nums">
              <span aria-hidden>↑</span>
              {rule.newCount} new
            </span>
          ) : null}
          {rule.fixedCount > 0 ? (
            <span className="text-[11.5px] font-medium text-[var(--ok)]">
              {rule.fixedCount} fixed
            </span>
          ) : null}
          {rule.impact ? (
            <span className="text-[11.5px] text-[var(--muted)]">· {rule.impact}</span>
          ) : null}
        </div>

        <h4 className="m-0 text-[15px] leading-snug font-bold tracking-tight text-[var(--text)] normal-case">
          {rule.headline}
        </h4>

        {rule.why ? (
          <p className="mt-1.5 mb-0 max-w-[92ch] text-[12.5px] leading-[1.55] text-[var(--muted)]">
            {rule.why}
          </p>
        ) : null}
        {rule.fix ? (
          // Tinted like the popup on the list, so "what do I do" looks the same
          // wherever you meet it.
          <p className="mt-2.5 mb-0 max-w-[92ch] rounded-lg bg-emerald-50 px-3 py-2 text-[12.5px] leading-[1.55] text-[var(--text)]">
            <b className="font-semibold">How to fix: </b>
            {rule.fix}
          </p>
        ) : null}
      </section>

      <section className="overflow-hidden rounded-xl border border-[var(--line)] bg-[var(--panel)]">
        <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[var(--line)] bg-[var(--sunken)] px-4 py-2.5">
          <div className="flex items-baseline gap-2">
            <span className="text-[12px] font-semibold text-[var(--text)]">
              Affected {unitOf(rule).many}
            </span>
            <span className="text-[11.5px] text-[var(--muted)] tabular-nums">
              ({rule.pages.length})
            </span>
          </div>
          {fresh > 0 ? (
            <span className="text-[11.5px] text-[var(--muted)] tabular-nums">
              {fresh} new since the previous crawl
            </span>
          ) : null}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-[12.5px]">
            <thead>
              <tr className="text-[10.5px] font-semibold tracking-wider text-[var(--muted)] uppercase">
                {/* "Link" on a broken-link check: the address in this column is
                    the dead one on somebody else's server, and the pages that
                    point at it are in the detail underneath. */}
                <th className="border-b border-[var(--line)] py-2 pr-3 pl-4 font-semibold">
                  {unitOf(rule).column}
                </th>
                <th className="w-[80px] border-b border-[var(--line)] py-2 pr-3 font-semibold">
                  Status
                </th>
                <th className="w-[120px] border-b border-[var(--line)] py-2 pr-3 font-semibold">
                  Issues on page
                </th>
                <th className="w-[110px] border-b border-[var(--line)] py-2 pr-4 font-semibold">
                  Since
                </th>
              </tr>
            </thead>
            <tbody>
              {rule.pages.map((p, i) => (
                <tr key={i} className="align-top transition-colors hover:bg-[var(--sunken)]">
                  <td className="border-b border-[var(--line)] py-2.5 pr-3 pl-4">
                    <button
                      type="button"
                      onClick={() => onOpenPage(p.url || '')}
                      className="max-w-full cursor-pointer truncate border-0 bg-transparent p-0 text-left font-mono text-[12px] font-medium text-[var(--gold-ink)] shadow-none hover:underline"
                      title={p.url}
                    >
                      {p.url}
                    </button>
                    {p.detail ? (
                      <div className="mt-0.5 max-w-[92ch] text-[11.5px] leading-[1.5] text-[var(--muted)]">
                        {p.detail.slice(0, 220)}
                      </div>
                    ) : null}
                  </td>
                  <td className="border-b border-[var(--line)] py-2.5 pr-3">
                    <StatusPill status={p.httpStatus} />
                  </td>
                  <td className="border-b border-[var(--line)] py-2.5 pr-3 text-[var(--muted)] tabular-nums">
                    {p.issueCount || '—'}
                  </td>
                  <td className="border-b border-[var(--line)] py-2.5 pr-4">
                    <StatePill state={p.state} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

/* ---------------- Level 3: one page, and everything on it ---------------- */

/** A label/value pair in the page's summary card.
 *
 *  Label and value on one line, not stacked. Stacked, eleven facts made a
 *  column as tall as the issue list beside it, and the eye had to travel twice
 *  as far to answer "how heavy is this page?". Long values (a canonical URL)
 *  still wrap onto their own line underneath, which is the case stacking was
 *  protecting and is now the exception rather than the rule. */
function SummaryRow({
  label,
  value,
  wrap = false,
}: {
  label: string;
  value: React.ReactNode;
  /** For values too long to sit beside their label — a canonical URL. */
  wrap?: boolean;
}) {
  if (value == null || value === '') return null;
  return (
    <div
      className={
        'border-b border-[var(--line)] py-1.5 last:border-b-0 ' +
        (wrap ? '' : 'flex items-baseline justify-between gap-3')
      }
    >
      <div className="shrink-0 text-[11.5px] text-[var(--muted)]">{label}</div>
      <div
        className={
          'text-[12.5px] font-medium text-[var(--text)] ' +
          (wrap ? 'mt-0.5 break-all' : 'text-right tabular-nums')
        }
      >
        {value}
      </div>
    </div>
  );
}

function PageIssueRow({ group, runId }: { group: PageIssueGroup; runId: number }) {
  const [open, setOpen] = useState(false);
  const style = severityStyle(group.severity);
  return (
    <li className="border-b border-[var(--line)] last:border-b-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full cursor-pointer items-center gap-3 rounded-none border-0 bg-transparent px-3 py-2.5 text-left text-[13px] text-[var(--text)] shadow-none transition-colors hover:bg-[var(--sunken)]"
      >
        {/* The severity bar sits inside the row's padding rather than outside
            it, so a list of these lines up with the tables on the levels above
            instead of stepping 3px to the left of them. */}
        <span className={'h-5 w-[3px] shrink-0 rounded-sm ' + style.bar} aria-hidden />
        <span className="shrink-0 text-[10px] text-[var(--muted)]">{open ? '▾' : '▸'}</span>
        <span className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          <span className="font-medium">{group.name}</span>
          {/* A non-SEO group is named after its type, and its category is that
              same type — printing both gave "Accessibility Accessibility". */}
          {group.category && group.category !== group.name ? (
            <span className="rounded-md bg-[var(--sunken)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--muted)]">
              {group.category}
            </span>
          ) : null}
          {group.count > 1 ? (
            <span className="rounded-full bg-[var(--sunken)] px-2 py-0.5 text-[11px] text-[var(--muted)] tabular-nums">
              ×{group.count}
            </span>
          ) : null}
          {group.newCount > 0 ? (
            <span className="inline-flex items-center gap-0.5 text-[11.5px] font-medium text-[var(--err)] tabular-nums">
              <span aria-hidden>↑</span>
              {group.newCount} new
            </span>
          ) : null}
        </span>
      </button>

      {open ? (
        <div className="pb-3 pl-[22px]">
          {group.why ? (
            <p className="mt-0 mb-2 max-w-[80ch] text-[12.5px] text-[var(--muted)]">{group.why}</p>
          ) : null}
          {group.fix ? (
            <p className="mt-0 mb-2 max-w-[80ch] text-[12.5px] text-[var(--text)]">
              <b className="font-semibold">How to fix:</b> {group.fix}
            </p>
          ) : null}
          <ul className="ilist m-0 list-none p-0">
            {group.items.map((it, i) => (
              <li key={i}>
                {/* The evidence accordion lives only down here, on one issue on
                    one page — which is the question it answers. */}
                <TestEvidence
                  item={it}
                  runId={runId}
                  status="fail"
                  header={
                    <>
                      <span className={'istate ' + (it.state === 'new' ? 'inew' : 'iopen')}>
                        {it.state === 'new' ? 'NEW' : 'STILL OPEN'}
                      </span>
                      {it.detail ? it.detail.slice(0, 220) : it.type}
                    </>
                  }
                />
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </li>
  );
}

function PageView({
  runId,
  url,
  onBack,
  backLabel,
}: {
  runId: number;
  url: string;
  onBack: () => void;
  backLabel: string;
}) {
  const [state, setState] = useState<{ data?: PageDetail; error?: string }>({});
  const load = useCallback(
    () => api<PageDetail>('/api/runs/' + runId + '/page?url=' + encodeURIComponent(url)),
    [runId, url]
  );
  useEffect(() => {
    let live = true;
    setState({});
    load()
      .then((d) => live && setState({ data: d }))
      .catch((e) => live && setState({ error: errorText(e) }));
    return () => {
      live = false;
    };
  }, [load]);

  if (state.error)
    return (
      <div>
        <Back onClick={onBack}>{backLabel}</Back>
        <div className="muted">Could not load this page: {state.error}</div>
      </div>
    );
  if (!state.data)
    return (
      <div>
        <Back onClick={onBack}>{backLabel}</Back>
        <div className="muted">Loading…</div>
      </div>
    );

  const d = state.data;
  const s = d.summary;
  const markup = s && s.markup;

  return (
    <div>
      <Back onClick={onBack}>{backLabel}</Back>

      {/* Grouped at the left rather than spread across the row. This panel is as
          wide as the site table, which is wider than the window on a laptop, so
          anything pushed to the far edge — the status, the open-in-new-tab
          link — is exactly what scrolls out of sight. */}
      {/* The page as a card, like the check on the level above it. Grouped at
          the left rather than spread across the row: this panel is as wide as
          the site table, which is wider than the window on a laptop, so
          anything pushed to the far edge is exactly what scrolls out of sight. */}
      <section className="mb-3 rounded-xl border border-[var(--line)] bg-[var(--panel)] px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className="max-w-[72ch] truncate font-mono text-[13px] font-semibold text-[var(--text)]"
            title={d.url}
          >
            {d.url}
          </span>
          {/* Opens the real page in a new tab — the thing the summary describes. */}
          <a
            href={d.url}
            target="_blank"
            rel="noreferrer noopener"
            className="shrink-0 text-[13px] text-[var(--gold-ink)] no-underline hover:underline"
            title="Open this page in a new tab"
          >
            ↗
          </a>
          <StatusPill status={d.status} />
        </div>
        {d.title ? (
          <div className="mt-1 text-[12.5px] text-[var(--muted)]">{d.title}</div>
        ) : null}
      </section>

      {!d.resultsAvailable ? (
        <div className="muted mb-3 text-[12.5px]">
          The stored crawl for this version has been pruned, so only the issue list below survives —
          the page summary and the evidence behind each issue are no longer available.
        </div>
      ) : null}

      <div className="flex flex-wrap items-start gap-5">
        {s ? (
          <div className="min-w-[230px] flex-[0_0_260px] overflow-hidden rounded-xl border border-[var(--line)] bg-[var(--panel)]">
            <h4 className="m-0 border-b border-[var(--line)] bg-[var(--sunken)] px-4 py-2.5 text-[12px] font-semibold text-[var(--text)] normal-case">
              Summary
            </h4>
            <div className="px-4 py-1">
              <SummaryRow label="Load time" value={s.loadMs == null ? null : `${s.loadMs} ms`} />
              <SummaryRow label="Incoming internal links" value={s.incomingInternalLinks} />
              <SummaryRow label="Outgoing internal links" value={s.outgoingInternalLinks} />
              <SummaryRow label="Outgoing external links" value={s.outgoingExternalLinks} />
              <SummaryRow label="Images" value={s.images} />
              <SummaryRow
                label="Page weight"
                value={s.weightKB == null ? null : `${s.weightKB} KB · ${s.requests} requests`}
              />
              <SummaryRow label="Largest Contentful Paint" value={s.lcp == null ? null : `${s.lcp} ms`} />
              {/* `undefined` means this run predates the field, which is not the
                  same as the page having no canonical — so it says nothing. */}
              {s.canonical !== undefined ? (
                <SummaryRow
                  wrap
                  label="Canonical"
                  value={
                    s.canonical ? (
                      <span className="font-mono text-[11.5px] break-all">{s.canonical}</span>
                    ) : (
                      <span className="text-[var(--warn)]">None</span>
                    )
                  }
                />
              ) : null}
              {markup !== undefined ? (
                <SummaryRow
                  wrap
                  label="Markup"
                  value={
                    markup ? (
                      <span className="text-[12px] font-normal">
                        {[
                          markup.openGraph && 'Open Graph',
                          markup.twitterCard && 'Twitter Cards',
                          markup.jsonLd > 0 && `Schema.org JSON-LD (${markup.jsonLd})`,
                        ]
                          .filter(Boolean)
                          .join(' · ') || 'None found'}
                      </span>
                    ) : null
                  }
                />
              ) : null}
            </div>
          </div>
        ) : null}

        <div className="min-w-[320px] flex-1 overflow-hidden rounded-xl border border-[var(--line)] bg-[var(--panel)]">
          <h4 className="m-0 flex items-baseline gap-2 border-b border-[var(--line)] bg-[var(--sunken)] px-4 py-2.5 text-[12px] font-semibold text-[var(--text)] normal-case">
            Issues found
            <span className="text-[11.5px] font-normal text-[var(--muted)] tabular-nums">
              ({d.issueCount})
            </span>
          </h4>
          {!d.groups.length ? (
            <div className="muted px-4 py-3 text-[12.5px]">
              Nothing was found wrong with this page.
            </div>
          ) : (
            <ul className="m-0 list-none p-0">
              {d.groups.map((g) => (
                <PageIssueRow key={g.key} group={g} runId={runId} />
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

/* ---------------- Overview ---------------- */

/** One headline number. Four of these is the whole of Semrush's Overview that
 *  this crawl can honestly fill. */
function Stat({
  n,
  label,
  tone = 'text-[var(--text)]',
}: {
  n: React.ReactNode;
  label: string;
  tone?: string;
}) {
  return (
    <div className="min-w-[124px] flex-1 rounded-xl border border-[var(--line)] bg-[var(--panel)] px-3.5 py-3">
      <div className={'text-[22px] leading-none font-semibold tabular-nums ' + tone}>{n}</div>
      <div className="mt-1.5 text-[11.5px] text-[var(--muted)]">{label}</div>
    </div>
  );
}

/** A labelled proportion. Width is the encoding; the count is printed beside it
 *  because a bar nobody can measure is decoration. */
function Bar({ label, n, total, tone }: { label: string; n: number; total: number; tone: string }) {
  const pct = total > 0 ? Math.round((n / total) * 100) : 0;
  return (
    <div className="mb-1.5 flex items-center gap-2.5">
      <span className="w-[190px] shrink-0 truncate text-[12px] text-[var(--text)]" title={label}>
        {label}
      </span>
      <span className="h-[8px] flex-1 overflow-hidden rounded-full bg-[var(--sunken)]">
        <span className={'block h-full rounded-full ' + tone} style={{ width: pct + '%' }} />
      </span>
      <span className="w-[74px] shrink-0 text-right text-[11.5px] text-[var(--muted)] tabular-nums">
        {n} · {pct}%
      </span>
    </div>
  );
}

/** A count split into parts: one bar, and a legend that names every segment.
 *
 *  The bar carries the proportion and the legend carries the numbers, because
 *  a segment two pixels wide is unreadable on its own and a list of numbers
 *  makes you do the division yourself. Segments with a count of zero are left
 *  out of the bar but kept in the legend — "Broken: 0" is worth reading, and a
 *  zero-width segment is not worth drawing. */
function SplitBar({
  total,
  parts,
}: {
  total: number;
  parts: { label: string; n: number; tone: string; dot: string }[];
}) {
  return (
    <div>
      <div className="mb-2.5 flex h-[10px] w-full overflow-hidden rounded-full bg-[var(--sunken)]">
        {parts
          .filter((p) => p.n > 0)
          .map((p) => (
            <span
              key={p.label}
              className={p.tone}
              style={{ width: total > 0 ? (p.n / total) * 100 + '%' : 0 }}
              title={`${p.label}: ${p.n}`}
            />
          ))}
      </div>
      <ul className="m-0 list-none p-0">
        {parts.map((p) => (
          <li key={p.label} className="flex items-center gap-2 py-[3px] text-[12px]">
            <span className={'size-2 shrink-0 rounded-full ' + p.dot} aria-hidden />
            <span className="min-w-0 flex-1 truncate text-[var(--muted)]">{p.label}</span>
            <span className="shrink-0 font-medium text-[var(--text)] tabular-nums">{p.n}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A headline count with its trend underneath — the shape Semrush's Errors and
 *  Warnings cards use.
 *
 *  Drawn here rather than through lib/charts' lineChart: that one is built for a
 *  520px panel with axis ticks and an end label, and squeezed into a card it
 *  stretches (it sets preserveAspectRatio: none) and prints text too small to
 *  read. This needs no axis — the number above it is the value, and the line
 *  only has to answer "which way is it going". */
function TrendCard({
  n,
  label,
  values,
  tone,
  stroke,
}: {
  n: number;
  label: string;
  /** One point per recorded version, oldest first. */
  values: number[];
  tone: string;
  stroke: string;
}) {
  const delta = values.length >= 2 ? n - values[values.length - 2] : null;

  // A flat line at the top of the box reads as "high and steady" when the real
  // story is "zero throughout", so the scale always includes zero.
  const max = Math.max(1, ...values);
  const W = 150;
  const H = 34;
  const pt = (v: number, i: number) => {
    const x = values.length === 1 ? W : (i / (values.length - 1)) * W;
    return [x, H - (v / max) * (H - 3)] as const;
  };
  const line = values.map((v, i) => pt(v, i).join(' ')).join(' L ');
  const area = values.length >= 2 ? `M ${line} L ${W} ${H} L 0 ${H} Z` : '';

  return (
    <div className="min-w-[168px] flex-1 rounded-xl border border-[var(--line)] bg-[var(--panel)] px-3.5 py-3">
      <div className="flex items-baseline gap-2">
        <span className={'text-[22px] leading-none font-bold tabular-nums ' + tone}>{n}</span>
        {delta === null ? null : delta === 0 ? (
          <span className="text-[11px] text-[var(--muted)]">no change</span>
        ) : (
          // Up is worse here — these are counts of faults — so the colours are
          // the other way round from a chart of something you want to grow.
          <span
            className={
              'text-[11px] font-medium tabular-nums ' +
              (delta > 0 ? 'text-[var(--err)]' : 'text-[var(--ok)]')
            }
          >
            {delta > 0 ? '+' : ''}
            {delta}
          </span>
        )}
      </div>
      <div className="mt-1 text-[10.5px] font-semibold tracking-wider text-[var(--muted)] uppercase">
        {label}
      </div>
      {values.length >= 2 ? (
        <svg viewBox={`0 0 ${W} ${H}`} className="mt-2 h-[34px] w-full" preserveAspectRatio="none" aria-hidden>
          <path d={area} fill={stroke} fillOpacity="0.12" />
          <path
            d={`M ${line}`}
            fill="none"
            stroke={stroke}
            strokeWidth="1.5"
            strokeLinejoin="round"
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
      ) : (
        // One crawl is not a trend. Said rather than drawn as a flat line,
        // which would imply nothing has changed rather than that nothing has
        // been compared.
        <div className="mt-2 flex h-[34px] items-center text-[11px] text-[var(--muted)]">
          First recorded crawl
        </div>
      )}
    </div>
  );
}

function OverviewTab({ d, onOpenRule }: { d: SeoResponse; onOpenRule: (r: SeoRule) => void }) {
  // The five checks costing the most pages. Semrush leads its Overview with the
  // same idea: what to do first, not everything at once.
  const worst = [...d.rules].sort((a, b) => b.count - a.count).slice(0, 5);
  const totalNew = d.rules.reduce((n, r) => n + r.newCount, 0);

  // Issues per severity, one point per recorded version, oldest first. Every
  // rule carries its own trend and its severity never changes, so summing the
  // rules of a severity at each index gives that severity's history — the same
  // data the per-check sparklines draw, read down the other axis.
  const historyFor = (s: SeoSeverity) => {
    const rules = d.rules.filter((r) => r.severity === s);
    const len = Math.max(0, ...rules.map((r) => r.trend.length));
    return Array.from({ length: len }, (_, i) =>
      rules.reduce((n, r) => n + (r.trend[i]?.count ?? 0), 0)
    );
  };

  // Pages split the way the Crawled Pages card in the design splits them.
  // Only two segments, because only two are known: a page either has an SEO
  // issue or it does not. Semrush also shows Redirects and Blocked, which would
  // need per-page data this tab does not carry.
  const crawled = d.pagesCrawled ?? 0;
  const affected = d.counts.pages;
  const clean = Math.max(0, crawled - affected);

  return (
    <div>
      {/* The design's top row: a split count on the left, then one card per
          severity carrying its own number, its movement and its trend. */}
      <div className="mb-4 flex flex-wrap items-stretch gap-2.5">
        {crawled > 0 ? (
          <div className="min-w-[210px] flex-1 rounded-xl border border-[var(--line)] bg-[var(--panel)] px-3.5 py-3">
            <div className="flex items-baseline gap-2">
              <span className="text-[22px] leading-none font-bold text-[var(--text)] tabular-nums">
                {crawled}
              </span>
              <span className="text-[10.5px] font-semibold tracking-wider text-[var(--muted)] uppercase">
                Pages crawled
              </span>
            </div>
            <div className="mt-2.5">
              <SplitBar
                total={crawled}
                parts={[
                  { label: 'No audit issues', n: clean, tone: 'bg-[var(--ok)]', dot: 'bg-[var(--ok)]' },
                  { label: 'Have issues', n: affected, tone: 'bg-[var(--warn)]', dot: 'bg-[var(--warn)]' },
                ]}
              />
            </div>
          </div>
        ) : null}

        <TrendCard
          n={d.counts.critical}
          label="Critical"
          values={historyFor('critical')}
          tone="text-[var(--err)]"
          stroke="#b81e38"
        />
        <TrendCard
          n={d.counts.warning}
          label="Warnings"
          values={historyFor('warning')}
          tone="text-[var(--warn)]"
          stroke="#b45309"
        />
        <TrendCard
          n={d.counts.notice}
          label="Notices"
          values={historyFor('notice')}
          tone="text-[var(--muted)]"
          stroke="#737373"
        />
      </div>

      {/* The four plain counters that led this tab are gone: three of them are
          now the cards above, with their movement attached, and "checks failing"
          is the badge on the Issues tab. */}
      <div className="muted mb-4 text-[12.5px]">
        <b className="font-semibold text-[var(--text)]">
          {d.counts.rules} {d.counts.rules === 1 ? 'check is' : 'checks are'} failing
        </b>{' '}
        across {d.counts.issues} {d.counts.issues === 1 ? 'issue' : 'issues'}
        {d.counts.fixed > 0 ? (
          <>
            {' '}
            · <b className="font-semibold text-[var(--ok)]">{d.counts.fixed} fixed</b>
            {d.previousVersion ? ` since v${d.previousVersion}` : ''}
          </>
        ) : null}
      </div>

      <Panel title="By area" count={d.categories.length}>
        {d.categories.map((c) => (
          <Bar
            key={c}
            label={c}
            n={d.rules.filter((r) => r.category === c).length}
            total={d.counts.rules}
            tone="bg-[var(--gold)]"
          />
        ))}
      </Panel>

      <Panel
        title="Worst checks"
        count={worst.length}
        flush
        right={<span className="text-[11.5px] text-[var(--muted)]">by pages affected</span>}
      >
      <ul className="m-0 list-none p-0">
        {worst.map((r) => (
          <li key={r.id} className="border-b border-[var(--line)] last:border-b-0">
            <button
              type="button"
              onClick={() => onOpenRule(r)}
              className="flex w-full cursor-pointer shadow-none items-center gap-3 border-0 bg-transparent px-4 py-2 text-left hover:bg-[var(--sunken)]"
            >
              <span
                className={'w-[3px] shrink-0 self-stretch rounded-sm ' + SEVERITY_STYLE[r.severity].bar}
                aria-hidden
              />
              <span className="min-w-0 flex-1 truncate text-[13px] text-[var(--text)]">
                {r.headline}
              </span>
              <span className="shrink-0 text-[11px] text-[var(--muted)]">{r.category}</span>
              <span className="w-[70px] shrink-0 text-right text-[12px] text-[var(--muted)] tabular-nums">
                {said(r.count, unitOf(r))}
              </span>
            </button>
          </li>
        ))}
      </ul>
      </Panel>

      {totalNew > 0 && d.previousVersion ? (
        <div className="mt-3 text-[12.5px] text-[var(--err)]">
          {totalNew} of these {totalNew === 1 ? 'issue is' : 'issues are'} new since v
          {d.previousVersion}.
        </div>
      ) : null}
    </div>
  );
}

/* Statistics, Compare Crawls and Progress tabs sat here and were removed.
 *
 * Statistics re-described the same crawl the other tabs already show; Compare
 * Crawls duplicated the run panel's own "What changed" a level above this one;
 * and Progress plotted a trend the per-check sparklines already carry. Three
 * tabs nobody opened is three tabs of clutter in front of the two that get used.
 */

/* ---------------- The tab bar ---------------- */

// Semrush's seven, minus JS Impact. That tab compares a page as the raw HTML
// serves it against the page once JavaScript has run; this crawler renders every
// page with JavaScript already on and never fetches the raw HTML separately, so
// there is no second version to compare against. A tab that can only ever say
// "not measured" is worse than no tab.
type TabKey = 'overview' | 'issues' | 'pages';

const AUDIT_TABS: { key: TabKey; label: string }[] = [
  { key: 'overview', label: 'Overview' },
  { key: 'issues', label: 'Issues' },
  { key: 'pages', label: 'Crawled Pages' },
  // Overview carries no badge on purpose: it is a view of the same crawl rather
  // than a collection with a size, and a number on it would be a third way of
  // saying 9 and 30.
];

/** The stored crawl, for the one tab that reads it rather than the issue list.
 *  Not fetched at all until Crawled Pages is opened — it is the largest payload
 *  this tab can ask for, and is wasted on anyone who never opens it. */
function useCrawledPages(runId: number, enabled: boolean) {
  const [state, setState] = useState<{ data?: CrawledPagesResponse; error?: string }>({});
  useEffect(() => {
    if (!enabled || state.data || state.error) return;
    let live = true;
    api<CrawledPagesResponse>('/api/runs/' + runId + '/pages')
      .then((d) => live && setState({ data: d }))
      .catch((e) => live && setState({ error: errorText(e) }));
    return () => {
      live = false;
    };
  }, [runId, enabled, state.data, state.error]);
  return state;
}

type View =
  | { level: 'issues' }
  | { level: 'rule'; rule: SeoRule }
  | { level: 'page'; url: string; from: SeoRule | null };

/** What was crawled, above the tabs — the line Semrush heads its Site Audit
 *  with. Device and JS-rendering are deliberately absent: neither is recorded
 *  per run, so stating today's site setting here would describe a crawl that
 *  may never have used it. */
function MetaLine({ d }: { d: SeoResponse }) {
  const host = (() => {
    if (!d.siteUrl) return null;
    try {
      return new URL(d.siteUrl).host;
    } catch {
      return d.siteUrl;
    }
  })();

  // Every audit issue with the address it was found at, as a file. Built here
  // from data the tab already holds rather than through a new endpoint: each
  // rule arrives carrying all of its pages (what View URLs lists), so a round
  // trip would only fetch them again.
  //
  // One row per affected URL, not one per check. The first version had a row
  // per check and no addresses, which answered "what is wrong" but not "where",
  // and "where" is what the person fixing it opens the file for. The check's
  // copy is repeated on each of its rows so that a filtered or sorted
  // spreadsheet still says what every row is about.
  //
  // Not a substitute for the run row's Excel and Google Sheets exports above,
  // which carry the whole run. This is the audit issues and nothing else, which
  // is what somebody looking at this tab is asking for.
  const exportCsv = () => {
    const cell = (v: unknown) => {
      const s = String(v ?? '');
      // Quote always. A description containing a comma or a newline is the
      // normal case here, not the exception.
      return '"' + s.replace(/"/g, '""') + '"';
    };
    const rows: unknown[][] = [
      [
        'Issue',
        'Area',
        'Severity',
        'URL',
        'Details',
        'HTTP status',
        'Impact',
        'Why it matters',
        'How to fix',
      ],
    ];
    for (const r of d.rules) {
      const about = [r.headline, r.category, SEVERITY_TEXT[r.severity]];
      const copy = [r.impact, r.why, r.fix];
      // A check with no pages to list still gets its row: dropping it would
      // make the file disagree with the count on screen.
      if (!r.pages.length) {
        rows.push([...about, '', '', '', ...copy]);
        continue;
      }
      for (const p of r.pages) {
        // On a broken external link the URL is the dead address, and the pages
        // pointing at it are in the detail — the same split the drill-down uses.
        // A null status is a pruned payload, left blank rather than written 0.
        //
        // No New / Still open column: it was in the first cut and taken out on
        // request. The file is a list of what to fix, and whether an issue is
        // new since the last version doesn't change the fix.
        rows.push([...about, p.url, p.detail, p.httpStatus ?? '', ...copy]);
      }
    }
    // BOM so Excel opens it as UTF-8 rather than mangling the typographic
    // quotes and dashes the rule copy is written with.
    const blob = new Blob(['﻿' + rows.map((r) => r.map(cell).join(',')).join('\r\n')], {
      type: 'text/csv;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `seo-issues-${host || 'site'}-v${d.version}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // Filled with the accent, the same lime as the selected tab above it. It was
  // a white secondary button and on the grey panel it read as part of the
  // background — nobody saw it was there. `shadow-none` and the radius are
  // still needed: dashboard.css gives every <button> a lime shadow and a pill
  // radius, and a background utility alone does not reset either.
  const btn =
    'inline-flex shrink-0 cursor-pointer shadow-none items-center gap-1.5 rounded-lg border border-[var(--accent)] bg-[var(--accent)] px-3 py-1.5 text-[12px] font-semibold text-[var(--on-accent)] transition-colors hover:border-[var(--accent-hover)] hover:bg-[var(--accent-hover)]';

  return (
    <div className="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <div className="flex min-w-0 items-center gap-3">
        <span
          className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-[var(--accent)] text-[var(--on-accent)]"
          aria-hidden
        >
          <Icon name="globe" className="size-5" />
        </span>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            {host ? (
              <a
                href={d.siteUrl!}
                target="_blank"
                rel="noreferrer noopener"
                className="font-mono text-[14px] font-bold tracking-tight text-[var(--text)] no-underline hover:text-[var(--gold-ink)]"
              >
                {host}
              </a>
            ) : null}
            <span className="ver shrink-0">v{d.version}</span>
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11.5px] text-[var(--muted)]">
            {d.finishedAt ? (
              <span className="flex items-center gap-1.5 whitespace-nowrap">
                {/* Green because this run completed — the tab only ever shows a
                    finished run, so the dot is a state, not an animation. */}
                <span className="size-1.5 rounded-full bg-[var(--ok)]" aria-hidden />
                Completed {fmtStamp(d.finishedAt)}
              </span>
            ) : null}
            {d.pagesCrawled != null ? (
              <>
                <span aria-hidden>·</span>
                <span className="font-medium whitespace-nowrap text-[var(--text)]">
                  {d.pagesCrawled}
                  {d.maxPages ? ` / ${d.maxPages}` : ''} pages crawled
                </span>
              </>
            ) : null}
          </div>
        </div>
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-2">
        {/* A "Diff vs v0.3" button stood here and opened the Compare Crawls
            tab. Both are gone: the run panel one level above this already has
            "What changed", which is the same comparison and is where anybody
            looking for it goes first. */}
        <button type="button" onClick={exportCsv} className={btn}>
          <Icon name="sheet" className="size-3.5" />
          Export SEO issues
        </button>
      </div>
    </div>
  );
}

function TabBar({
  tab,
  onChange,
  counts,
}: {
  tab: TabKey;
  onChange: (k: TabKey) => void;
  /** Badge per tab, for the two that are collections with a size. */
  counts: Partial<Record<TabKey, number | null>>;
}) {
  return (
    <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2 border-b border-[var(--line)]">
      <ul className="m-0 flex list-none flex-wrap gap-1 p-0" role="tablist">
        {AUDIT_TABS.map((t) => {
          const on = t.key === tab;
          const n = counts[t.key];
          return (
            <li key={t.key} className="m-0">
              <button
                type="button"
                role="tab"
                aria-selected={on}
                onClick={() => onChange(t.key)}
                // Three things here are fighting dashboard.css's global
                // `button` rule, which paints every button as a solid lime pill:
                //
                //   shadow-none   its box-shadow is what drew a faint box round
                //                 every tab. Nothing else here overrides a
                //                 shadow, so it survived and made the row look
                //                 like six buttons rather than a tab strip.
                //   rounded-none  its border-radius, same story.
                //   border-t/x-0  NOT `border-0`. Pairing `border-0` with
                //                 `border-b-2` is the hazard this codebase
                //                 documents: both are utilities, Tailwind emits
                //                 them in its own order, and `border-0` won —
                //                 cancelling the underline that marks the active
                //                 tab. Per-side resets never collide.
                className={
                  'flex cursor-pointer items-center gap-1.5 rounded-none border-t-0 border-r-0 border-b-2 border-l-0 bg-transparent px-3 pt-1.5 pb-2 text-[13px] shadow-none transition-colors ' +
                  (on
                    ? 'border-b-[var(--gold-ink)] font-semibold text-[var(--text)]'
                    : 'border-b-transparent font-medium text-[var(--muted)] hover:border-b-[var(--line)] hover:text-[var(--text)]')
                }
              >
                {t.label}
                {n == null ? null : (
                  <span
                    className={
                      'inline-flex min-w-[18px] items-center justify-center rounded-full px-1.5 text-[10.5px] leading-[17px] font-bold tabular-nums ' +
                      (on
                        ? 'bg-[var(--accent)] text-[var(--on-accent)]'
                        : 'bg-[var(--sunken)] text-[var(--muted)]')
                    }
                  >
                    {n}
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ul>
      {/* The ClickUp steps and the severity meanings live in the guide, so the
          way to them sits on the strip every view of this tab shares. */}
      <GuideLink section="seo-audit" label="How to use this tab" />
    </div>
  );
}

export function SeoAudit({ runId, group = 'seo' }: { runId: number; group?: GroupKey }) {
  const [state, setState] = useState<{ data?: SeoResponse; error?: string }>({});
  const [view, setView] = useState<View>({ level: 'issues' });
  const [tab, setTab] = useState<TabKey>('issues');

  // The site audit keeps its own address, so a browser on this bundle still gets
  // it from an API that predates the grouped route.
  const load = useCallback(
    () =>
      api<SeoResponse>(
        '/api/runs/' + runId + (group === 'seo' ? '/seo' : '/grouped/' + group)
      ),
    [runId, group]
  );
  useEffect(() => {
    let live = true;
    load()
      .then((d) => live && setState({ data: d }))
      .catch((e) => live && setState({ error: errorText(e) }));
    return () => {
      live = false;
    };
  }, [load]);

  // Every hook above every early return — the crawl is only fetched once one of
  // the two tabs that need it is open, but the hook itself must run every render.
  const crawl = useCrawledPages(runId, tab === 'pages');

  const openRule = useCallback((rule: SeoRule) => {
    // Reached from Overview and Compare as well as from the Issues list, so it
    // has to carry the reader to the tab the drill-down lives in.
    setTab('issues');
    setView({ level: 'rule', rule });
  }, []);

  const copy = GROUP_COPY[group];
  if (state.error) return <div className="muted">Could not load {copy.what}: {state.error}</div>;
  if (!state.data) return <div className="muted">Loading…</div>;
  const d = state.data;

  // The Issues tab, with its three levels. A clean version is no longer an early
  // return for the whole component: Crawled Pages and Statistics still have
  // something to say about a site with no issues, and "which pages did it
  // check?" is asked most often exactly when nothing came back.
  const issues = !d.rules.length ? (
    <div className="muted py-2.5">
      {copy.empty}
      {d.counts.fixed > 0 ? ` — ${d.counts.fixed} were fixed since v${d.previousVersion}` : ''}.
    </div>
  ) : view.level === 'page' ? (
    <PageView
      runId={runId}
      url={view.url}
      backLabel={view.from ? view.from.headline : 'All checks'}
      onBack={() => setView(view.from ? { level: 'rule', rule: view.from } : { level: 'issues' })}
    />
  ) : view.level === 'rule' ? (
    <RuleView
      rule={view.rule}
      onBack={() => setView({ level: 'issues' })}
      onOpenPage={(url) => setView({ level: 'page', url, from: view.rule })}
    />
  ) : (
    <IssuesView d={d} runId={runId} onOpenRule={(rule) => setView({ level: 'rule', rule })} />
  );

  // The two tabs built on the stored crawl share one fetch and one set of
  // failure states, so neither has to repeat them.
  const fromCrawl = (render: (pages: CrawledPage[]) => React.ReactNode) => {
    if (crawl.error) return <div className="muted">Could not load the crawled pages: {crawl.error}</div>;
    if (!crawl.data) return <div className="muted">Loading…</div>;
    if (!crawl.data.resultsAvailable) {
      return (
        <div className="muted max-w-[80ch] py-2.5 text-[12.5px]">
          The stored crawl for this version has been pruned, so the page-by-page record is no longer
          available. The checks it raised are still on the Issues tab — only the list of pages it
          visited is gone.
        </div>
      );
    }
    return render(crawl.data.pages);
  };

  // Held to a readable measure. The panel around this is as wide as the site
  // table, which on a laptop is wider than the window — left unconstrained,
  // every row's right-hand end sits in a part of the page nobody scrolls to.
  //
  // 1000 was that measure until the filter row became one line: the chips come
  // to roughly 1200px on a site with four areas, so at 1000 the row this change
  // exists to straighten out simply wrapped again. Widened to fit them with a
  // little to spare, and no further — the sparkline column is the right-hand
  // end here, and past this it drifts away from the text it belongs to. A site
  // with more areas than fit still wraps, now between the two chip groups
  // rather than through the middle of one.
  // The other grouped tabs are the Issues view alone: the crawl header and the
  // Overview, Crawled Pages and Statistics sub-tabs belong to the site audit —
  // see GROUP_COPY.
  if (group !== 'seo') {
    return (
      <div className="max-w-[1260px]">
        {d.note ? (
          <div className="mb-3 flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-[12.5px] text-amber-900">
            <Icon name="info" className="mt-px size-4 shrink-0" />
            <span>{d.note}</span>
          </div>
        ) : null}
        {issues}
      </div>
    );
  }

  return (
    <div className="max-w-[1260px]">
      <MetaLine d={d} />
      <TabBar
        tab={tab}
        onChange={setTab}
        counts={{ issues: d.counts.rules, pages: d.pagesCrawled }}
      />

      {tab === 'overview' ? (
        <OverviewTab d={d} onOpenRule={openRule} />
      ) : tab === 'issues' ? (
        issues
      ) : (
        fromCrawl((pages) => <CrawledPages pages={pages} runId={runId} />)
      )}
    </div>
  );
}
