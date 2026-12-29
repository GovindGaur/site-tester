'use client';

// The three things a site row can expand into: its version history, its trend
// charts, and its test-case manager.

import { useCallback, useEffect, useRef, useState } from 'react';
import { api, downloadResponse, errorText, send } from '@/lib/api';
import { divergingBars, lineChart, trendTable } from '@/lib/charts';
import { Stamp, StampHint } from '@/components/Stamp';
import { DesignSkipped, Delta, Pill } from './SiteCells';
import { RunPanel, RUN_PANEL_LABELS, type PanelKind } from './RunPanels';
import { useAccess } from '@/components/shell/access';
import { useToast } from '@/components/Toasts';
import type { RunRow, TrendRun } from '@/types';

/* ---------------- Trends ---------------- */

// The metrics worth trending, each on its own chart. Deliberately NOT combined:
// issue counts and milliseconds share no scale, and putting two y-axes on one
// plot would invent a correlation that isn't in the data.
const TREND_METRICS = [
  { key: 'issue_count', name: 'Issues found', unit: '' },
  { key: 'avg_load_ms', name: 'Average load time', unit: 'ms' },
  { key: 'a11y_issues', name: 'Accessibility issues', unit: '' },
  { key: 'seo_issues', name: 'SEO findings', unit: '' },
  { key: 'lcp_ms', name: 'Largest Contentful Paint', unit: 'ms' },
  { key: 'ssl_days_left', name: 'Certificate days remaining', unit: 'd' },
] as const;

const versionLabels = (runs: TrendRun[]) => runs.map((r) => (r.version ? 'v' + r.version : '—'));

export function TrendsPanel({
  siteId,
  fetchTrend,
}: {
  siteId: number;
  fetchTrend: (siteId: number) => Promise<{ runs: TrendRun[] }>;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [error, setError] = useState('');
  const [runs, setRuns] = useState<TrendRun[] | null>(null);

  useEffect(() => {
    let live = true;
    fetchTrend(siteId)
      .then((d) => live && setRuns(d.runs))
      .catch((e) => live && setError(errorText(e)));
    return () => {
      live = false;
    };
  }, [siteId, fetchTrend]);

  // The charts are built as detached DOM by lib/charts.ts, so they are mounted
  // rather than rendered. Everything around them is ordinary markup.
  useEffect(() => {
    const el = box.current;
    if (!el || !runs || runs.length < 2) return;
    el.replaceChildren();

    const labels = versionLabels(runs);
    const grid = document.createElement('div');
    grid.className = 'charts';
    // New vs fixed is an above/below-the-baseline story, so it gets the
    // diverging form rather than another line.
    grid.appendChild(
      divergingBars(
        'Issues introduced vs fixed',
        labels,
        runs.map((r) => r.new_issues || 0),
        runs.map((r) => r.fixed_issues || 0)
      )
    );
    for (const m of TREND_METRICS) {
      const values = runs.map((r) => (r[m.key] == null ? null : r[m.key]));
      // Skip a metric that was never measured, rather than showing an empty box.
      if (!values.some((v) => v != null)) continue;
      grid.appendChild(lineChart(m.name, labels, values, { unit: m.unit }));
    }
    el.appendChild(grid);

    // The same numbers without hovering — the charts' tooltips enhance, they
    // must not be the only way to read a value.
    const details = document.createElement('details');
    details.style.marginTop = '14px';
    const summary = document.createElement('summary');
    summary.className = 'muted';
    summary.style.cursor = 'pointer';
    summary.style.fontSize = '12.5px';
    summary.textContent = 'Show these figures as a table';
    details.appendChild(summary);
    details.appendChild(
      trendTable(labels, [
        { name: 'Issues', values: runs.map((r) => r.issue_count) },
        { name: 'New', values: runs.map((r) => r.new_issues) },
        { name: 'Fixed', values: runs.map((r) => r.fixed_issues) },
        { name: 'Load ms', values: runs.map((r) => r.avg_load_ms) },
        { name: 'A11y', values: runs.map((r) => r.a11y_issues) },
        { name: 'SEO', values: runs.map((r) => r.seo_issues) },
        { name: 'LCP', values: runs.map((r) => r.lcp_ms) },
        { name: 'Cert days', values: runs.map((r) => r.ssl_days_left) },
      ])
    );
    el.appendChild(details);
  }, [runs]);

  if (error) return <p className="muted">Could not load trends: {error}</p>;
  if (!runs) return <>Loading trends…</>;
  if (runs.length < 2) {
    return (
      <p className="muted">
        {runs.length
          ? 'Only one completed version so far — trends appear from the second run.'
          : 'No completed runs yet.'}
      </p>
    );
  }
  return (
    <>
      <div className="muted" style={{ marginBottom: 12 }}>
        Last {runs.length} completed versions. A gap means that check was switched off for that run.
      </div>
      <div ref={box} />
    </>
  );
}

/* ---------------- Version history ---------------- */

// `needs` names the area a panel belongs to, if any — the same key
// lib/features.js uses, and the same shape as ROW_PANELS in DashboardPage.
// "What changed" and "Test results" are the report itself and answer to nobody;
// the Checklist is where manual test cases get marked off, so it goes with the
// area those cases belong to.
const PANEL_KINDS: { kind: PanelKind; needs?: string }[] = [
  { kind: 'changes' },
  { kind: 'results' },
  { kind: 'checklist', needs: 'library' },
];

export function HistoryPanel({
  siteId,
  openRunPanel,
  onTogglePanel,
  onRefresh,
}: {
  siteId: number;
  /**
   * runId → which of its three panels is showing. Owned by the dashboard so the
   * background poll knows something is open and leaves the table alone.
   */
  openRunPanel: Record<number, PanelKind>;
  onTogglePanel: (kind: PanelKind, runId: number) => void;
  onRefresh: () => Promise<void>;
}) {
  const toast = useToast();
  const [runs, setRuns] = useState<RunRow[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const { runs } = await api<{ runs: RunRow[] }>('/api/sites/' + siteId + '/runs?limit=25');
      setRuns(runs);
    } catch (e) {
      setError(errorText(e));
    }
  }, [siteId]);

  useEffect(() => {
    load();
  }, [load]);

  if (error) return <div className="muted">Could not load version history: {error}</div>;
  if (!runs) return <>Loading version history…</>;
  if (!runs.length)
    return <div className="muted">No versions yet — run the site to create v0.1.</div>;

  async function downloadReport(runId: number) {
    setBusy('xlsx' + runId);
    try {
      const r = await fetch('/api/runs/' + runId + '/report.xlsx');
      await downloadResponse(r, 'site-tester-report.xlsx');
    } catch (e) {
      toast(errorText(e));
    } finally {
      setBusy(null);
    }
  }

  async function downloadDesignDoc(runId: number) {
    setBusy('docx' + runId);
    try {
      const r = await fetch('/api/runs/' + runId + '/design.docx');
      await downloadResponse(r, 'design-comparison.docx');
    } catch (e) {
      toast(errorText(e));
    } finally {
      setBusy(null);
    }
  }

  async function createSheet(runId: number) {
    setBusy('gsheet' + runId);
    try {
      const d = await send<{ url: string; shareProblems?: string[] }>(
        '/api/runs/' + runId + '/gsheet',
        'POST',
        {}
      );
      window.open(d.url, '_blank', 'noopener');
      if (d.shareProblems && d.shareProblems.length) {
        toast('Sheet created, but sharing failed for: ' + d.shareProblems.join('; '));
      } else {
        toast('Sheet created and shared.', true);
      }
      await onRefresh();
      await load();
    } catch (err) {
      toast(errorText(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <table>
      <thead>
        <tr>
          <th>Version</th>
          <th>
            When
            <StampHint />
          </th>
          <th>By</th>
          <th>Result</th>
          {/* The five count columns are centred and the two deltas tinted, the
              same way the sites table above treats its own — so a version's
              line reads the same in both places. */}
          <th className="text-center">Issues</th>
          <th className="text-center">Fixed</th>
          <th className="text-center">New</th>
          <th className="text-center">Still open</th>
          <th className="text-center">Manual</th>
          <th>Report</th>
        </tr>
      </thead>
      <tbody>
        {runs.map((r) => {
          const manualTotal = (r.manual_pass || 0) + (r.manual_fail || 0) + (r.manual_skip || 0);
          return (
            <RunHistoryRow
              key={r.id}
              r={r}
              manualTotal={manualTotal}
              openRunPanel={openRunPanel}
              onTogglePanel={onTogglePanel}
              onDownload={downloadReport}
              onDownloadDoc={downloadDesignDoc}
              onCreateSheet={createSheet}
              busy={busy}
            />
          );
        })}
      </tbody>
    </table>
  );
}

function RunHistoryRow({
  r,
  manualTotal,
  openRunPanel,
  onTogglePanel,
  onDownload,
  onDownloadDoc,
  onCreateSheet,
  busy,
}: {
  r: RunRow;
  manualTotal: number;
  openRunPanel: Record<number, PanelKind>;
  onTogglePanel: (kind: PanelKind, runId: number) => void;
  onDownload: (runId: number) => void;
  onDownloadDoc: (runId: number) => void;
  onCreateSheet: (runId: number) => void;
  busy: string | null;
}) {
  // No useZone() here any more: the started-at cell is a <Stamp>, and Stamp
  // subscribes to the UK/India switch itself. See the note in Stamp.tsx.

  // Making a sheet goes through the Google integration, so it follows that
  // area: POST /api/runs/:id/gsheet refuses anybody who was not given Google
  // Sheets, and everybody once it is switched off. A button whose only outcome
  // is a refusal is worse than no button. A sheet already made keeps its link —
  // the document is at Google, it is not ours to take away, and nothing here
  // deletes anything.
  const { can } = useAccess();
  const sheetsOn = can('sheets');

  // Which of the three this account may actually open, and — as with the row's
  // own panels — an open one whose area has just gone reads as closed, because
  // Menu & access hands the new list straight back to the page rather than
  // waiting for a reload.
  const kinds = PANEL_KINDS.filter((p) => !p.needs || can(p.needs));
  const openKind = kinds.some((p) => p.kind === openRunPanel[r.id])
    ? openRunPanel[r.id]
    : undefined;

  const result =
    r.status === 'running' ? (
      <Pill kind="running">RUNNING</Pill>
    ) : r.status === 'error' ? (
      <Pill kind="error">ERROR</Pill>
    ) : r.design_skipped ? (
      <span className="inline-flex flex-col items-start gap-1">
        <Pill kind={r.overall === 'PASS' ? 'pass' : 'issues'}>{r.overall || '—'}</Pill>
        <DesignSkipped />
      </span>
    ) : (
      <Pill kind={r.overall === 'PASS' ? 'pass' : 'issues'}>{r.overall || '—'}</Pill>
    );

  // Who asked for this run. A name and a schedule are different kinds of
  // answer, and the column was showing them as the same word in the same grey:
  // the dot is lime for a person and grey for the clock.
  const person = !!r.triggered_by;
  const by = (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-white px-2 py-0.5 text-[11px] font-medium text-neutral-600 ring-1 ring-neutral-200 ring-inset">
      <span
        className={'size-1.5 shrink-0 rounded-full ' + (person ? 'bg-lime-700' : 'bg-neutral-400')}
        aria-hidden="true"
      />
      {r.triggered_by || r.trigger}
    </span>
  );

  return (
    <>
      {/* The history table sits on the sunken strip inside an expanded row, so
          a row lights up *towards* white rather than away from it. */}
      <tr className="transition-colors hover:bg-white/70">
        <td>
          {r.version ? (
            <>
              <span className="ver">v{r.version}</span>
              {/* Three views of one version, one at a time — same as the row
                  buttons above. The label used to flip to "Hide" when open,
                  which cost you the name of the thing you were looking at and
                  left the other two buttons looking equally unselected. It
                  keeps its name now and lights up instead. */}
              {r.status === 'done'
                ? kinds.map(({ kind }) => {
                    const open = openKind === kind;
                    return (
                      <span key={kind}>
                        {' '}
                        <button
                          className={open ? 'ghost sm on' : 'ghost sm'}
                          aria-expanded={open}
                          onClick={() => onTogglePanel(kind, r.id)}
                        >
                          {RUN_PANEL_LABELS[kind]}
                        </button>
                      </span>
                    );
                  })
                : null}
            </>
          ) : (
            <span className="muted">—</span>
          )}
        </td>
        {/* The hover keeps the long form it always had, now with "3h ago" in
            front of it — the one thing the cell stopped saying. */}
        <td className="whitespace-nowrap text-neutral-500">
          <Stamp iso={r.started_at} />
        </td>
        <td>{by}</td>
        <td>{result}</td>
        <td className="text-center tabular-nums">{r.issue_count ?? '—'}</td>
        <td className="bg-emerald-50/60 text-center tabular-nums">
          <Delta n={r.fixed_issues} kind="fixed" />
        </td>
        <td className="bg-rose-50/60 text-center tabular-nums">
          <Delta n={r.new_issues} kind="added" />
        </td>
        <td className="text-center tabular-nums text-neutral-600">{r.ongoing_issues ?? '—'}</td>
        <td className="text-center tabular-nums">
          {manualTotal ? (
            <>
              <span className="delta is-fixed">{r.manual_pass || 0}✓</span>
              {r.manual_fail ? (
                <>
                  {' '}
                  <span className="delta is-added">{r.manual_fail}✗</span>
                </>
              ) : null}
              {r.manual_skip ? (
                <>
                  {' '}
                  <span className="muted">{r.manual_skip}−</span>
                </>
              ) : null}
            </>
          ) : (
            <span className="muted">—</span>
          )}
        </td>
        <td>
          {r.has_results ? (
            <>
              {/* A Design Match run reports one thing — the page against its
                  design — and reports it as prose with screenshots. The workbook
                  is the audit view of a crawl, and there is no crawl here, so it
                  is the document that is offered instead of it.
                  Decided from the RUN's own recorded checks: the site's mode may
                  have changed since, which would put the button on the wrong rows
                  in both directions. */}
              {r.is_design_match ? (
                <button className="ghost sm" disabled={busy === 'docx' + r.id} onClick={() => onDownloadDoc(r.id)}>
                  {busy === 'docx' + r.id ? 'Building…' : '⬇ Word'}
                </button>
              ) : (
                <button className="ghost sm" disabled={busy === 'xlsx' + r.id} onClick={() => onDownload(r.id)}>
                  {busy === 'xlsx' + r.id ? 'Building…' : '⬇ Excel'}
                </button>
              )}{' '}
              {r.gsheet_url ? (
                <a className="sheetlink" href={r.gsheet_url} target="_blank" rel="noopener">
                  📊 Open sheet
                </a>
              ) : sheetsOn ? (
                <button
                  className="ghost sm"
                  disabled={busy === 'gsheet' + r.id}
                  onClick={() => onCreateSheet(r.id)}
                >
                  {busy === 'gsheet' + r.id ? 'Creating…' : '📊 Google Sheet'}
                </button>
              ) : null}
            </>
          ) : (
            <span className="muted">not stored</span>
          )}
        </td>
      </tr>
      {openKind ? (
        <tr>
          <td colSpan={13}>
            <RunPanel kind={openKind} runId={r.id} />
          </td>
        </tr>
      ) : null}
      {/* A driver exception, and the one row in this table that is not a
          result. Tinted, edged in rose and set in the mono face, because it is
          the engine's own words rather than ours — and because a version whose
          run fell over must not read as a version that passed. */}
      {r.error ? (
        <tr className="bg-rose-50/50">
          <td
            colSpan={13}
            className="border-l-4 border-l-rose-500 font-mono text-[11px] leading-relaxed break-words text-rose-700"
          >
            <span aria-hidden="true">⚠ </span>
            {r.error}
          </td>
        </tr>
      ) : null}
    </>
  );
}
