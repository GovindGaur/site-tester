'use client';

// The site-audit tab's Crawled Pages view: every URL the run visited, counted by
// its audit issues.
//
// It exists because every other view in the tab is issue-shaped, and a page with
// no problems therefore appears in none of them. On the run this was built
// against that is 8 pages of 30 — crawled, audited, clean, and invisible.
// "Did it even look at this page?" had no answer before this.
//
// So a clean page is a row here like any other, and the default sort is by issue
// count descending: the table opens on the worst pages, and scrolling to the
// bottom is how you confirm the quiet ones were seen.
//
// `auditIssueCount`, not `issueCount`. This column has to count what the tab
// around it lists — SEO checks, broken images and broken links — or its Clean
// number contradicts the check rows above. It deliberately leaves out the
// categories that are not in this tab: a page that is merely slow is clean here.
//
// Presentational: the crawl is fetched once by SeoAudit and shared with
// Statistics, which reads the same rows. Fetching here as well would pull the
// largest payload this tab can ask for twice.
//
// Modelled on Semrush's Crawled Pages, minus three of its columns. Internal
// link rank, pageviews and AI-bot blocking are absent from this crawler's
// stored record, and a column of em-dashes would imply we looked and found
// nothing rather than never having looked. Load time is here instead, which
// Semrush does not show and this crawler does measure.
//
// Crawl depth was in that list until it wasn't. It is still not *stored* — but
// every page's internal links are, and depth is a distance in exactly that
// graph, so the server derives it (lib/crawlgraph.js) and runs crawled long
// before this column existed have one without being re-crawled.
//
// Reaudit is the other borrowed column, and it stops short of what Semrush
// does with it. There, re-auditing a URL rewrites the campaign's data. Here a
// run is a numbered version that a client's spreadsheet was generated from, so
// the recheck reports what it found and changes nothing: the row shows "3 → 1"
// beside the stored count, and v1.0.3 still means what it meant when it was
// sent.

import { Fragment, useCallback, useMemo, useState } from 'react';
import { Panel } from './SeoAudit';
import { errorText, send } from '@/lib/api';
import type { CrawledPage, PageRecheck, RecheckedIssue } from '@/types';

type SortKey = 'issues' | 'url' | 'status' | 'load' | 'links' | 'depth';

/** Clicks from the entry page, as a reader says it. Null is the crawl's link
 *  graph never reaching the page, which is unknown rather than zero — so it
 *  gets the em-dash every other unknown in this table gets. */
const depthLabel = (depth: number | null) =>
  depth == null ? '—' : depth === 1 ? '1 click' : `${depth} clicks`;

// Takes the two values rather than the page, because a recheck has the same two
// and wants them drawn the same way. A second pill that coloured 404 slightly
// differently would read as a different kind of fact.
const StatusPill = ({ status, error }: { status: number | null; error: string | null }) => {
  if (error) {
    return (
      <span
        className="shrink-0 rounded-full bg-rose-50 px-2 py-0.5 text-[11px] font-medium text-[var(--err)]"
        title={error}
      >
        ERR
      </span>
    );
  }
  if (status == null) return <span className="text-[var(--muted)]">—</span>;
  return (
    <span
      className={
        'shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium tabular-nums ' +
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
};

/* ---------------- Reaudit ----------------
 *
 * One page, visited again, right now. The server writes nothing (see
 * lib/recheck.js and the route in server.js), so everything below is about
 * saying what was found without implying it was filed.
 */

type RecheckState =
  | { phase: 'running' }
  | { phase: 'failed'; error: string }
  | { phase: 'done'; data: PageRecheck };

const seconds = (ms: number | null) => (ms == null ? '—' : (ms / 1000).toFixed(1) + 's');

/** Up to three names, then a count. A page with eleven accessibility findings
 *  would otherwise print eleven names into a table row. */
const namesOf = (list: RecheckedIssue[]) => {
  const names = [...new Set(list.map((i) => i.name))];
  const shown = names.slice(0, 3).join(', ');
  return names.length > 3 ? `${shown} and ${names.length - 3} more` : shown;
};

/** One line of the recheck summary. Colour carries the same meaning it does
 *  everywhere else in this tab: green is a thing that improved, red is a thing
 *  that is wrong, grey is a thing we are not claiming either way about. */
const Line = ({ tone, label, list }: { tone: 'ok' | 'err' | 'muted'; label: string; list: RecheckedIssue[] }) =>
  !list.length ? null : (
    <div className="mt-1 flex gap-1.5">
      <span
        className={
          'shrink-0 font-semibold ' +
          (tone === 'ok'
            ? 'text-[var(--ok)]'
            : tone === 'err'
              ? 'text-[var(--err)]'
              : 'text-[var(--muted)]')
        }
      >
        {list.length} {label}
      </span>
      <span className="text-[var(--muted)]">{namesOf(list)}</span>
    </div>
  );

/** A group of checks the visit could not settle, with the reason it could not.
 *  Grey and stated, never folded into the counts above. */
const NotRechecked = ({ list, why }: { list: RecheckedIssue[]; why: string }) =>
  !list.length ? null : (
    <div className="mt-1 flex gap-1.5">
      <span className="shrink-0 font-semibold text-[var(--muted)]">{list.length} not re-checked</span>
      <span className="text-[var(--muted)]">
        {namesOf(list)} — {why}
      </span>
    </div>
  );

/** The row that opens under a page after it has been re-audited. A row of its
 *  own rather than more cells: the honest version of this result needs a
 *  sentence — which checks could not be re-run, and that nothing was saved —
 *  and a sentence does not fit in a 90px column. */
function RecheckDetail({ state, span }: { state: RecheckState; span: number }) {
  return (
    <tr className="bg-[var(--sunken)]">
      <td className="border-b border-[var(--line)] px-4 py-2 text-[12px]" colSpan={span}>
        {state.phase === 'running' ? (
          <span className="text-[var(--muted)]">Loading the page again…</span>
        ) : state.phase === 'failed' ? (
          <span className="text-[var(--err)]">{state.error}</span>
        ) : (
          <RecheckSummary data={state.data} />
        )}
      </td>
    </tr>
  );
}

function RecheckSummary({ data }: { data: PageRecheck }) {
  const { was, now } = data;
  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        <b className="font-semibold text-[var(--text)]">Checked just now</b>
        <StatusPill status={now.status} error={now.error} />
        <span className="text-[var(--muted)] tabular-nums">
          {seconds(now.loadMs)}
          {was.loadMs != null && now.loadMs != null ? (
            <span className="ml-1">(was {seconds(was.loadMs)})</span>
          ) : null}
        </span>
      </div>

      {now.error ? (
        <div className="mt-1 text-[var(--err)]">The page did not load this time: {now.error}</div>
      ) : null}

      <Line tone="ok" label="fixed since this version" list={data.fixed} />
      <Line tone="err" label="new since this version" list={data.appeared} />
      <Line tone="muted" label="still there" list={data.stillOpen} />
      {/* Named, not hidden. These are the checks one visit cannot answer, and
          leaving them out of the summary is how a recheck comes to read as
          "all clear". Two reasons, two sentences: one needs the other pages,
          the other needs a fair measurement. */}
      <NotRechecked
        list={data.notRechecked.filter((i) => i.reason !== 'timing')}
        why="these compare this page against the rest of the site, so they need a full run"
      />
      <NotRechecked
        list={data.notRechecked.filter((i) => i.reason === 'timing')}
        why="one cold page load is not comparable with a page measured during a crawl"
      />

      {!data.fixed.length && !data.appeared.length && !data.stillOpen.length && !data.notRechecked.length ? (
        <div className="mt-1 text-[var(--muted)]">
          This version recorded nothing against this page, and nothing came back now either.
        </div>
      ) : null}

      <div className="mt-1.5 text-[11.5px] text-[var(--muted)]">
        Nothing was saved — this version and its report are unchanged.
      </div>
    </div>
  );
}

/** The badge in the Audit issues cell. Counts the same types the number beside
 *  it counts — anything else would report a fixed slow page as progress on a
 *  column that never included it — and says "no change" rather than "0 fixed",
 *  because a zero next to a count reads as the count. */
const AUDIT_TYPES = ['SEO', 'Broken image', 'Broken external link'];

function RecheckBadge({ data }: { data: PageRecheck }) {
  const audit = (list: RecheckedIssue[]) => list.filter((i) => AUDIT_TYPES.includes(i.type)).length;
  const fixed = audit(data.fixed);
  const appeared = audit(data.appeared);
  const [text, tone] =
    fixed && appeared
      ? [`${fixed} fixed, ${appeared} new`, 'text-[var(--warn)]']
      : fixed
        ? [`${fixed} fixed`, 'text-[var(--ok)]']
        : appeared
          ? [`${appeared} new`, 'text-[var(--err)]']
          : ['no change', 'text-[var(--muted)]'];
  return <div className={'mt-0.5 text-[11px] font-medium ' + tone}>{text}</div>;
}

/** A sortable column heading. The arrow shows only on the active column, so the
 *  header row does not read as five competing controls. */
function Th({
  label,
  col,
  sort,
  dir,
  onSort,
  className = '',
  hint,
}: {
  label: string;
  col: SortKey;
  sort: SortKey;
  dir: 1 | -1;
  onSort: (c: SortKey) => void;
  className?: string;
  /** Hover text for a column whose number needs a caveat to be read honestly. */
  hint?: string;
}) {
  return (
    <th
      className={
        'border-b border-[var(--line)] py-1.5 pr-3 text-[11px] font-medium uppercase ' + className
      }
    >
      <button
        type="button"
        title={hint}
        onClick={() => onSort(col)}
        className={
          'inline-flex cursor-pointer shadow-none items-center gap-1 border-0 bg-transparent p-0 text-[11px] font-medium uppercase ' +
          (sort === col ? 'text-[var(--text)]' : 'text-[var(--muted)] hover:text-[var(--text)]')
        }
      >
        {label}
        {sort === col ? <span aria-hidden>{dir === 1 ? '▲' : '▼'}</span> : null}
      </button>
    </th>
  );
}

export function CrawledPages({ pages, runId }: { pages: CrawledPage[]; runId: number }) {
  const [query, setQuery] = useState('');
  const [only, setOnly] = useState<'all' | 'issues' | 'clean' | 'bad'>('all');
  const [sort, setSort] = useState<SortKey>('issues');
  const [dir, setDir] = useState<1 | -1>(-1);
  // Keyed by URL and held here only: a recheck is a live reading, and one kept
  // across a reload would be presented beside a version it was never taken for.
  const [checks, setChecks] = useState<Record<string, RecheckState>>({});

  // The server refuses a second browser anyway (lib/runner.js owns that rule).
  // Disabling the other buttons means somebody gets told before they press
  // rather than after, and stops a row of spinners that are all going to fail.
  const busy = Object.values(checks).some((c) => c.phase === 'running');

  const recheck = useCallback(
    async (url: string) => {
      setChecks((prev) => ({ ...prev, [url]: { phase: 'running' } }));
      try {
        const data = await send<PageRecheck>(`/api/runs/${runId}/page/recheck`, 'POST', { url });
        setChecks((prev) => ({ ...prev, [url]: { phase: 'done', data } }));
      } catch (e) {
        // The server's own sentence, which is written to be read — "a run is in
        // progress" is the common one and explains itself.
        setChecks((prev) => ({ ...prev, [url]: { phase: 'failed', error: errorText(e) } }));
      }
    },
    [runId]
  );

  const onSort = useCallback(
    (c: SortKey) => {
      // Re-picking the active column flips it; a new column starts on the
      // reading that is useful first — worst pages, slowest pages, A to Z.
      setDir((prev) => (c === sort ? ((prev * -1) as 1 | -1) : c === 'url' ? 1 : -1));
      setSort(c);
    },
    [sort]
  );

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const kept = pages.filter((p) => {
      if (only === 'issues' && !p.auditIssueCount) return false;
      if (only === 'clean' && p.auditIssueCount) return false;
      if (only === 'bad' && p.ok && !p.error) return false;
      if (!q) return true;
      return p.url.toLowerCase().includes(q) || p.title.toLowerCase().includes(q);
    });
    const by: Record<SortKey, (p: CrawledPage) => number | string> = {
      issues: (p) => p.auditIssueCount,
      url: (p) => p.url.toLowerCase(),
      status: (p) => p.status ?? 0,
      load: (p) => p.loadMs ?? 0,
      links: (p) => p.incomingInternalLinks,
      depth: (p) => p.depth ?? 0,
    };
    const pick = by[sort];
    return [...kept].sort((a, b) => {
      // A page with no depth has nothing to compare, so it sorts last in both
      // directions rather than flipping to the top when the arrow flips.
      // "Unknown" is not an extreme value of the thing being sorted, and on a
      // descending sort — deepest first — it would otherwise head the table.
      if (sort === 'depth' && (a.depth == null) !== (b.depth == null)) {
        return a.depth == null ? 1 : -1;
      }
      const x = pick(a);
      const y = pick(b);
      if (x < y) return -dir;
      if (x > y) return dir;
      // Ties settle on the URL, so the order does not reshuffle between renders
      // of identical data — every clean page has an issue count of 0.
      return a.url.localeCompare(b.url);
    });
  }, [pages, query, only, sort, dir]);

  const clean = pages.filter((p) => !p.auditIssueCount).length;
  const broken = pages.filter((p) => !p.ok || p.error).length;

  const chip = (key: typeof only, label: string, n: number) => (
    <button
      type="button"
      onClick={() => setOnly(key)}
      className={
        'flex shrink-0 cursor-pointer shadow-none items-center gap-1 rounded-lg border px-2 py-1 text-[12.5px] font-semibold transition-colors ' +
        (only === key
          ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]'
          : 'border-[var(--line)] bg-[var(--panel)] text-[var(--text)] hover:border-neutral-300 hover:bg-[var(--sunken)]')
      }
    >
      {label}
      <span
        className={
          'rounded-full px-1 py-px text-[11px] font-medium tabular-nums ' +
          (only === key ? 'bg-white/20' : 'bg-[var(--sunken)] text-[var(--muted)]')
        }
      >
        {n}
      </span>
    </button>
  );

  return (
    <div>
      <div className="muted mb-2.5 text-[12.5px]">
        <b className="font-semibold text-[var(--text)]">
          {pages.length} {pages.length === 1 ? 'page was' : 'pages were'} crawled
        </b>{' '}
        {/* The number worth stating: these pages are in no other view in this
            tab, because every other view lists things that are wrong. */}
        {clean > 0 ? (
          <>
            — {clean} of {clean === 1 ? 'them has' : 'them have'} no audit issues at all
          </>
        ) : (
          '— every one of them has at least one audit issue'
        )}
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-1">
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search URL or title…"
          aria-label="Search crawled pages"
          className="form-input mr-1 h-[30px] w-[200px] rounded-lg border border-[var(--line)] bg-[var(--panel)] px-2.5 text-[12.5px] text-[var(--text)]"
        />
        {chip('all', 'All', pages.length)}
        {chip('issues', 'With issues', pages.length - clean)}
        {chip('clean', 'Clean', clean)}
        {broken > 0 ? chip('bad', 'Did not load', broken) : null}
      </div>

      <Panel
        title="Crawled pages"
        count={rows.length}
        flush
        right={
          rows.length !== pages.length ? (
            <span className="text-[11.5px] text-[var(--muted)] tabular-nums">
              filtered from {pages.length}
            </span>
          ) : null
        }
      >
      {!rows.length ? (
        <div className="muted px-4 py-4 text-[12.5px]">Nothing matches that filter.</div>
      ) : (
        <div className="overflow-x-auto">
        <table className="w-full border-collapse text-[12.5px]">
          <thead>
            <tr className="text-left text-[var(--muted)]">
              <Th label="Page" col="url" sort={sort} dir={dir} onSort={onSort} className="pl-4" />
              <Th label="Status" col="status" sort={sort} dir={dir} onSort={onSort} className="w-[80px]" />
              <Th label="Audit issues" col="issues" sort={sort} dir={dir} onSort={onSort} className="w-[110px]" />
              <Th label="Load" col="load" sort={sort} dir={dir} onSort={onSort} className="w-[90px]" />
              <Th label="Links in" col="links" sort={sort} dir={dir} onSort={onSort} className="w-[90px]" />
              <Th
                label="Depth"
                col="depth"
                sort={sort}
                dir={dir}
                onSort={onSort}
                className="w-[95px] pr-4"
                hint="Clicks from the entry page, counted over the links this crawl found. A crawl that stopped at its page limit can read a page one click deeper than it really is."
              />
              {/* Not sortable: it is a button, not a measurement. */}
              <th className="w-[80px] border-b border-[var(--line)] py-1.5 pr-4 text-right text-[11px] font-medium uppercase text-[var(--muted)]">
                Reaudit
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((p) => {
              const state = checks[p.url];
              return (
              <Fragment key={p.url}>
              <tr className="hover:bg-[var(--sunken)]">
                <td className="border-b border-[var(--line)] py-2 pr-3 pl-4">
                  <div className="flex items-center gap-1.5">
                    <span className="max-w-[62ch] truncate font-mono text-[12px]" title={p.url}>
                      {p.url}
                    </span>
                    <a
                      href={p.url}
                      target="_blank"
                      rel="noreferrer noopener"
                      className="shrink-0 text-[var(--gold-ink)] no-underline hover:underline"
                      title="Open this page in a new tab"
                    >
                      ↗
                    </a>
                  </div>
                  {p.title ? (
                    <div
                      className="max-w-[62ch] truncate text-[11.5px] text-[var(--muted)]"
                      title={p.title}
                    >
                      {p.title}
                    </div>
                  ) : null}
                </td>
                <td className="border-b border-[var(--line)] py-2 pr-3">
                  <StatusPill status={p.status} error={p.error} />
                </td>
                <td className="border-b border-[var(--line)] py-2 pr-3 tabular-nums">
                  {p.auditIssueCount ? (
                    <span className="font-medium text-[var(--text)]">{p.auditIssueCount}</span>
                  ) : (
                    <span className="text-[var(--ok)]">None</span>
                  )}
                  {/* The stored count stays the headline. A recheck adds what it
                      verified underneath rather than replacing the number: this
                      version really did record that many, and overwriting it
                      would put a figure on the row that no report agrees with. */}
                  {state && state.phase === 'done' ? <RecheckBadge data={state.data} /> : null}
                </td>
                <td className="border-b border-[var(--line)] py-2 pr-3 tabular-nums text-[var(--muted)]">
                  {p.loadMs == null ? '—' : (p.loadMs / 1000).toFixed(1) + 's'}
                </td>
                <td className="border-b border-[var(--line)] py-2 pr-3 tabular-nums text-[var(--muted)]">
                  {p.incomingInternalLinks}
                </td>
                <td
                  className="border-b border-[var(--line)] py-2 pr-4 tabular-nums text-[var(--muted)]"
                  title={
                    p.depth == null
                      ? 'No route to this page in the links this crawl recorded'
                      : undefined
                  }
                >
                  {depthLabel(p.depth)}
                </td>
                <td className="border-b border-[var(--line)] py-2 pr-4 text-right">
                  <button
                    type="button"
                    onClick={() => recheck(p.url)}
                    disabled={busy}
                    aria-label={`Reaudit ${p.url}`}
                    title={
                      busy
                        ? 'One page at a time — wait for the page being rechecked to finish'
                        : 'Load this page again now and report what changed. Nothing is saved: this version stays as it is.'
                    }
                    className={
                      // `shadow-none` and the explicit border are not optional:
                      // the stylesheet makes every bare <button> a filled pill,
                      // and this one has to read as the quiet row control it is.
                      'inline-flex h-[26px] w-[26px] cursor-pointer items-center justify-center rounded-lg border border-[var(--line)] bg-[var(--panel)] p-0 text-[13px] font-medium shadow-none transition-colors ' +
                      (busy
                        ? 'text-[var(--muted)]'
                        : 'text-[var(--text)] hover:border-neutral-300 hover:bg-[var(--sunken)]')
                    }
                  >
                    <span
                      aria-hidden
                      className={
                        'inline-block leading-none ' +
                        (state && state.phase === 'running' ? 'animate-spin' : '')
                      }
                    >
                      ↻
                    </span>
                  </button>
                </td>
              </tr>
              {state ? <RecheckDetail state={state} span={7} /> : null}
              </Fragment>
              );
            })}
          </tbody>
        </table>
        </div>
      )}
      </Panel>
    </div>
  );
}
