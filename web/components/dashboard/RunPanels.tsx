'use client';

// The three panels a version row can open: what changed, the full test results,
// and the manual checklist. Each fetches its own data.
//
// In public/dashboard.html these were kept open across the dashboard's 2s
// re-render by a Set of run ids plus a hidden <tr> per panel, because a panel
// known only to the DOM would silently collapse while you were still reading it.
// Here the Set still decides what is open — the parent owns it — but the panel
// is a mounted component, so its own state (which tab, which marks) survives
// without any restoring dance.

import { useCallback, useEffect, useState } from 'react';
import { api, errorText, send } from '@/lib/api';
import { TestEvidence } from '@/components/Evidence';
import { SeoAudit } from './SeoAudit';
import { MODE_LABELS } from './SiteCells';
import { Stamp } from '@/components/Stamp';
import { useToast } from '@/components/Toasts';
import { useLightbox } from '@/components/Lightbox';
import type {
  ChangesResponse,
  DesignFindingsResponse,
  ChecklistItem,
  ChecklistResponse,
  GroupKey,
  Issue,
  ManualResultRow,
  RunTestsResponse,
  TestItem,
} from '@/types';

export type PanelKind = 'changes' | 'results' | 'checklist';

export const RUN_PANEL_LABELS: Record<PanelKind, string> = {
  changes: 'What changed',
  results: 'Test results',
  checklist: 'Checklist',
};

const PANEL_WHAT: Record<PanelKind, string> = {
  changes: 'issues',
  results: 'test results',
  checklist: 'checklist',
};

/** Loading / error shell shared by all three, matching the original's wording. */
function usePanelData<T>(load: () => Promise<T>, kind: PanelKind) {
  const [state, setState] = useState<{ data?: T; error?: string }>({});
  useEffect(() => {
    let live = true;
    load()
      .then((d) => live && setState({ data: d }))
      .catch((e) => live && setState({ error: errorText(e) }));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (state.error)
    return {
      node: <div className="histwrap muted">Could not load {PANEL_WHAT[kind]}: {state.error}</div>,
    };
  if (!state.data) return { node: <div className="histwrap muted">Loading…</div> };
  return { data: state.data };
}

/* ---------------- Issues panel ---------------- */

// Issues are grouped by what actually broke, so you can answer "which
// functionality is down?" without reading past every slow page and JS error.
// Order is by how much each category usually matters.
//
// "Broken images" and "Broken links" were tabs of their own here and are not any
// more. Both drew one raw row per page — seven near-identical lines for one
// template fault — while the tab beside them was already turning ninety SEO
// findings into six things to fix. They are checks in that same grouped view
// now (see AUDIT_TYPES in server.js), which is why this row is headed Site audit
// rather than SEO: it stopped being only about search.
const ISSUE_CATEGORIES = [
  { key: 'func', label: '⚙ Functionality', types: ['Functionality failure'] },
  { key: 'failed', label: '✗ Failed pages', types: ['Page failed to load'] },
  { key: 'slow', label: '⏱ Slow pages', types: ['Slow load'] },
  { key: 'js', label: '⚠ JS errors', types: ['JavaScript error'] },
  {
    key: 'seo',
    label: '🔍 Site audit',
    types: ['SEO', 'Broken image', 'Broken external link'],
  },
  { key: 'a11y', label: '♿ Accessibility', types: ['Accessibility'] },
  { key: 'vitals', label: '📈 Web Vitals', types: ['Web Vitals'] },
  { key: 'cert', label: '🔒 Certificate', types: ['Certificate'] },
];

const categoryOf = (type: string) =>
  (ISSUE_CATEGORIES.find((c) => c.types.includes(type)) || { key: 'other' }).key;

// The tabs drawn as the grouped table — one row per check, with severity,
// affected pages, trend and a fix — rather than as one raw row per finding.
// The site audit was first; failed pages, JS errors and accessibility followed
// for the same reason: 602 near-identical JS error lines are eight things to
// fix. The badge on each tab still counts findings, so it reads larger than the
// number of rows the table shows.
const GROUPED_TABS: Record<string, GroupKey> = {
  seo: 'seo',
  failed: 'failed',
  js: 'js',
  a11y: 'a11y',
};

const STATE_BADGE: Record<string, [string, string]> = {
  new: ['inew', 'NEW'],
  open: ['iopen', 'STILL OPEN'],
  fixed: ['ifixed', 'FIXED'],
};
const STATUS_BADGE: Record<string, [string, string]> = {
  pass: ['ifixed', 'PASS'],
  fail: ['inew', 'FAIL'],
  skip: ['iopen', 'SKIP'],
};

const CAP = 100;

type StatedIssue = Issue & { state: 'new' | 'open' | 'fixed' };

export function ChangesPanel({ runId }: { runId: number }) {
  const { data: d, node } = usePanelData<ChangesResponse>(
    useCallback(() => api<ChangesResponse>('/api/runs/' + runId + '/changes'), [runId]),
    'changes'
  );
  // Which tab is showing. Survives the dashboard's background re-render because
  // this component stays mounted while the panel is open.
  const [tab, setTab] = useState('all');
  if (!d) return node!;

  // "new" and "still open" are both outstanding — what's broken right now.
  // "fixed" is history, so it gets its own tab rather than padding the counts.
  const items: StatedIssue[] = [
    ...d.added.map((i) => ({ ...i, state: 'new' as const })),
    ...d.ongoing.map((i) => ({ ...i, state: 'open' as const })),
  ];
  const fixed: StatedIssue[] = d.fixed.map((i) => ({ ...i, state: 'fixed' as const }));

  const counts: Record<string, number> = {};
  for (const i of items) {
    const key = categoryOf(i.type);
    counts[key] = (counts[key] || 0) + 1;
  }

  // The full roll call for this version, so passes and skips are reachable here
  // and not only in the issue list, which by definition holds failures.
  const tests: TestItem[] = (d.tests && d.tests.items) || [];
  // Bucketed once: the tab strip asks for each status' count and the body then
  // asks again for the one that is showing.
  const byStatusMap = new Map<string, TestItem[]>();
  for (const t of tests) {
    const list = byStatusMap.get(t.status);
    if (list) list.push(t);
    else byStatusMap.set(t.status, [t]);
  }
  const byStatus = (s: string) => byStatusMap.get(s) || [];

  const present = ISSUE_CATEGORIES.filter((c) => counts[c.key]);
  const tabs = [{ key: 'all', label: 'All', n: items.length }].concat(
    present.map((c) => ({ key: c.key, label: c.label, n: counts[c.key] }))
  );
  if (fixed.length) tabs.push({ key: 'fixed', label: '✅ Fixed', n: fixed.length });
  for (const [key, label] of [
    ['pass', '✓ Passed'],
    ['fail', '✗ Failed'],
    ['skip', '– Skipped'],
  ]) {
    if (byStatus(key).length) tabs.push({ key: 'st:' + key, label, n: byStatus(key).length });
  }

  let active = tab;
  if (!tabs.some((t) => t.key === active)) active = 'all';

  const statusTab = active.startsWith('st:') ? active.slice(3) : null;
  const shown = statusTab
    ? []
    : active === 'fixed'
      ? fixed
      : active === 'all'
        ? items
        : items.filter((i) => categoryOf(i.type) === active);

  // Only fall back to the bare "nothing here" line when there is genuinely
  // nothing to show. A clean version still has passes worth listing.
  const clean = !items.length && !fixed.length && !tests.length;

  return (
    <div className="histwrap">
      <div className="changes">
        <div className="muted" style={{ marginBottom: 10 }}>
          {d.previousVersion ? (
            <>
              Compared with <span className="ver">v{d.previousVersion}</span> →{' '}
              <span className="ver">v{d.version}</span>
            </>
          ) : (
            d.note || 'First recorded version — everything found is listed as new.'
          )}
        </div>

        {clean ? (
          <div className="muted" style={{ padding: '10px 2px' }}>
            No issues recorded for this version.
          </div>
        ) : (
          <>
            <div className="itabs">
              {tabs.map((t) => (
                <button
                  type="button"
                  key={t.key}
                  className={'itab' + (t.key === active ? ' on' : '')}
                  // Re-renders from the payload we already hold — no refetch, no flicker.
                  onClick={() => setTab(t.key)}
                >
                  {t.label}
                  <span className="icount">{t.n}</span>
                </button>
              ))}
            </div>

            {/* The site audit gets its own view rather than the flat list. One
                rule failing on ninety pages is one thing to fix, and ninety
                identical lines is how the one finding that differs gets missed.
                Mounted only while the tab is showing, so it fetches nothing
                until asked. */}
            {GROUPED_TABS[active] ? (
              // Keyed by tab so moving between two grouped tabs starts the
              // next one fresh — its own fetch, its own drill-down level —
              // rather than showing one tab's rows under another's name.
              <SeoAudit key={active} runId={runId} group={GROUPED_TABS[active]} />
            ) : statusTab ? (
              <ul className="ilist">
                {byStatus(statusTab).map((t, i) => {
                  const [cls, label] = STATUS_BADGE[statusTab];
                  return (
                    <li key={i}>
                      {/* The row is the control — see Evidence's `header`. */}
                      <TestEvidence
                        item={t}
                        runId={runId}
                        header={
                          <>
                            <span className={'istate ' + cls}>{label}</span>
                            <span className="itype">{t.name}</span>
                            {t.manual ? (
                              <>
                                {' '}
                                <span className="pill never">MANUAL</span>
                              </>
                            ) : null}
                            {t.detail ? ' — ' + t.detail.slice(0, 220) : ''}
                          </>
                        }
                      />
                    </li>
                  );
                })}
              </ul>
            ) : !shown.length ? (
              <div className="muted" style={{ padding: '10px 2px' }}>
                Nothing in this group.
              </div>
            ) : (
              <ul className="ilist">
                {shown.slice(0, CAP).map((i, idx) => {
                  const [cls, label] = STATE_BADGE[i.state];
                  return (
                    <li key={idx}>
                      {/* The issue itself is the accordion header, so clicking
                          anywhere on it opens the evidence — instead of a
                          "Show me where & how to fix it" pill on its own line
                          under every one of ninety findings.

                          Every outstanding issue carries evidence: a
                          functionality failure from its test's own trace, a
                          page-level one rebuilt by the server from what the
                          crawl stored. `fixed` issues have none — there is
                          nothing left to go and look at — and those render as
                          a plain row rather than disappearing. */}
                      <TestEvidence
                        item={i}
                        runId={runId}
                        status="fail"
                        header={
                          <>
                            <span className={'istate ' + cls}>{label}</span>
                            <span className="itype">{i.type}</span>
                            {i.detail ? ' — ' + i.detail.slice(0, 220) : ''}
                            {i.url ? <div className="iurl">{i.url}</div> : null}
                          </>
                        }
                      />
                    </li>
                  );
                })}
                {shown.length > CAP ? (
                  <li className="muted">
                    …and {shown.length - CAP} more — see the Excel report
                  </li>
                ) : null}
              </ul>
            )}
          </>
        )}
      </div>
    </div>
  );
}

/* ---------------- Full test results for a version ---------------- */

const RESULT_PILL: Record<string, string> = {
  pass: 'pass',
  fail: 'issues',
  skip: 'never',
  unmarked: 'paused',
};

function ResultRow({
  t,
  kind,
  runId,
}: {
  t: TestItem | ManualResultRow;
  kind: 'auto' | 'manual';
  runId?: number;
}) {
  const status = t.status || 'unmarked';
  const manual = t as ManualResultRow;
  const auto = t as TestItem;
  return (
    <tr>
      <td>
        <span className={'pill ' + (RESULT_PILL[status] || 'never')}>{status.toUpperCase()}</span>
      </td>
      <td className="sname">{auto.name || manual.title}</td>
      <td className="muted">
        {kind === 'manual'
          ? (manual.note || '') +
            (manual.markedBy ? (manual.note ? ' · ' : '') + 'marked by ' + manual.markedBy : '')
          : auto.detail || ''}
        {/* Automated results carry the steps, findings and screenshot that say
            where to go and fix it; a manual mark is just somebody's note. */}
        {kind === 'manual' ? null : <TestEvidence item={auto} runId={runId} />}
      </td>
    </tr>
  );
}

export function ResultsPanel({ runId }: { runId: number }) {
  const { data: d, node } = usePanelData<RunTestsResponse>(
    useCallback(() => api<RunTestsResponse>('/api/runs/' + runId + '/tests'), [runId]),
    'results'
  );
  if (!d) return node!;

  // Count from the listed results when we have them; fall back to the stored
  // summary once the payload has been pruned.
  const tally = { pass: 0, fail: 0, skip: 0 };
  for (const a of d.automated) if (tally[a.status] !== undefined) tally[a.status]++;
  const counts = d.automated.length ? tally : d.counts;
  const designRun = d.mode === 'page' && !d.automated.length;

  // Failures first — that's what anyone opening this is looking for.
  const order: Record<string, number> = { fail: 0, skip: 1, pass: 2 };
  const sorted = d.automated.slice().sort((a, b) => (order[a.status] ?? 3) - (order[b.status] ?? 3));

  return (
    <div className="histwrap">
      {designRun ? null : (
        <div className="muted" style={{ marginBottom: 10 }}>
          Every test in <span className="ver">v{d.version || '?'}</span> —{' '}
          <span className="pill pass">{counts.pass} PASSED</span>{' '}
          <span className="pill issues">{counts.fail} FAILED</span>{' '}
          <span className="pill never">{counts.skip} SKIPPED</span>
        </div>
      )}

      {designRun ? (
        <DesignFindings runId={runId} version={d.version} />
      ) : d.automated.length ? (
        <table>
          <thead>
            <tr>
              <th style={{ width: 90 }}>Result</th>
              <th>Test case</th>
              <th>Detail</th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((t, i) => (
              <ResultRow t={t} kind="auto" runId={runId} key={i} />
            ))}
          </tbody>
        </table>
      ) : !d.resultsAvailable ? (
        <p className="muted" style={{ margin: 0 }}>
          Per-test detail for this version is no longer stored — only the newest few runs per site
          keep their full payload. The counts above come from the run summary.
        </p>
      ) : (
        <p className="muted" style={{ margin: 0 }}>
          This run had no automated tests:{' '}
          {d.mode && MODE_LABELS[d.mode] ? MODE_LABELS[d.mode] : 'this mode'} does not run the functionality tests.
        </p>
      )}

      {d.manual.length ? (
        <>
          <div className="muted" style={{ margin: '16px 0 8px' }}>
            Manual checklist
          </div>
          <table>
            <thead>
              <tr>
                <th style={{ width: 90 }}>Result</th>
                <th>Test case</th>
                <th>Note</th>
              </tr>
            </thead>
            <tbody>
              {d.manual.map((t, i) => (
                <ResultRow t={t} kind="manual" key={i} />
              ))}
            </tbody>
          </table>
        </>
      ) : null}
    </div>
  );
}

/* ---------------- Manual checklist for a version ---------------- */

export function ChecklistPanel({ runId }: { runId: number }) {
  // No useZone() here any more: the "Last marked by … · <date>" under each
  // check is a <Stamp>, which subscribes itself. See the note in Stamp.tsx.
  const toast = useToast();
  const { data: d, node } = usePanelData<ChecklistResponse>(
    useCallback(() => api<ChecklistResponse>('/api/runs/' + runId + '/checklist'), [runId]),
    'checklist'
  );
  // Marks and notes made since the panel opened, so picking a result reflects
  // immediately without collapsing the open checklist.
  const [local, setLocal] = useState<Record<number, { status?: string; note?: string }>>({});

  if (!d) return node!;
  // Deliberately no longer points at the Tests button. That button belongs to
  // the Test library area and goes with it when it is switched off (FEATURES in
  // lib/features.js), whereas this panel is a finished run's own results and
  // stays either way — so the old wording sent people to a button that may not
  // be on the row any more.
  if (!d.items.length) {
    return (
      <div className="histwrap muted">
        No manual test cases are defined for this site, so this version has nothing to tick off.
      </div>
    );
  }

  const noteOf = (m: ChecklistItem) => local[m.id]?.note ?? m.note ?? '';
  const statusOf = (m: ChecklistItem) => local[m.id]?.status ?? m.status ?? '';

  async function mark(m: ChecklistItem, status: string) {
    try {
      await send('/api/runs/' + runId + '/checklist', 'POST', {
        testCaseId: m.id,
        status,
        note: noteOf(m),
      });
      setLocal((prev) => ({ ...prev, [m.id]: { ...prev[m.id], status } }));
    } catch (err) {
      toast(errorText(err));
    }
  }

  return (
    <div className="histwrap">
      <div className="muted" style={{ marginBottom: 8 }}>
        Manual checklist for <span className="ver">v{d.version || '?'}</span>
      </div>
      {d.items.map((m) => (
        <div className="chkitem" key={m.id}>
          <div className="chkhead">
            <div>
              <b>{m.title}</b>
              {m.steps ? <div className="chkmeta steps">{m.steps}</div> : null}
              {m.expected ? (
                <div className="chkmeta expected">
                  <b>Expected:</b> {m.expected}
                </div>
              ) : null}
            </div>
            <div className="chkbtns">
              {(
                [
                  ['pass', '✓ Pass'],
                  ['fail', '✗ Fail'],
                  ['skip', 'Skip'],
                ] as const
              ).map(([s, label]) => (
                <button
                  type="button"
                  key={s}
                  className={statusOf(m) === s ? 'on ' + s : ''}
                  onClick={() => mark(m, s)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          <textarea
            className="chknote"
            placeholder="Note (optional) — saved when you pick a result"
            value={noteOf(m)}
            onChange={(e) =>
              setLocal((prev) => ({ ...prev, [m.id]: { ...prev[m.id], note: e.target.value } }))
            }
          />
          {m.marked_by ? (
            <div className="chkmeta">
              Last marked by {m.marked_by} · <Stamp iso={m.updated_at} />
            </div>
          ) : null}
        </div>
      ))}
    </div>
  );
}

// The Word report's findings, read in place; the Word button is only for when a file is wanted.
function DesignFindings({ runId, version }: { runId: number; version: string | null }) {
  const lightbox = useLightbox();
  const { data: d, node } = usePanelData<DesignFindingsResponse>(
    useCallback(() => api<DesignFindingsResponse>('/api/runs/' + runId + '/design'), [runId]),
    'results'
  );
  if (!d) return node!;
  if (d.error) {
    return (
      <p className="muted" style={{ margin: 0 }}>
        The design comparison did not run: {d.error}
      </p>
    );
  }

  const n = d.findings.reduce((sum, f) => sum + f.sentences.length, 0);
  let counter = 0;
  return (
    <>
      <div className="muted" style={{ marginBottom: 10 }}>
        Design comparison in <span className="ver">v{version || '?'}</span> —{' '}
        <span className={'pill ' + (n ? 'issues' : 'pass')}>
          {n} {n === 1 ? 'FINDING' : 'FINDINGS'}
        </span>{' '}
        · {d.sectionsCompared} of {d.sectionsTotal} sections compared
      </div>
      {d.note ? (
        <p className="muted" style={{ margin: '0 0 10px', fontStyle: 'italic' }}>
          {d.note}
        </p>
      ) : null}
      {!d.sectionsCompared ? (
        <p style={{ margin: 0 }}>
          Nothing was compared: none of the page&apos;s sections could be matched to the design, so this is not a pass.
          Check that the Figma link points at the page&apos;s whole frame.
        </p>
      ) : !n ? (
        <p className="muted" style={{ margin: 0 }}>
          No differences were found in the type, spacing or box sizes this comparison checks.
        </p>
      ) : (
        d.findings.map((f) => (
          <div key={f.index} style={{ marginBottom: 18 }}>
            {f.sentences.map((s) => (
              <p key={s} style={{ margin: '0 0 6px' }}>
                <b>{++counter}.</b> {s}
              </p>
            ))}
            {f.hasShot ? (
              <img
                src={'/api/runs/' + runId + '/design/' + f.index + '/shot'}
                alt={'Screenshot of ' + f.section}
                loading="lazy"
                style={{ display: 'block', maxWidth: 480, width: '100%', height: 'auto', border: '1px solid var(--line, #ddd)', borderRadius: 6, cursor: lightbox.available ? 'zoom-in' : 'default' }}
                onClick={() => lightbox.available && lightbox.open('/api/runs/' + runId + '/design/' + f.index + '/shot', 'Screenshot of ' + f.section)}
              />
            ) : null}
          </div>
        ))
      )}
    </>
  );
}

export function RunPanel({ kind, runId }: { kind: PanelKind; runId: number }) {
  if (kind === 'changes') return <ChangesPanel runId={runId} />;
  if (kind === 'results') return <ResultsPanel runId={runId} />;
  return <ChecklistPanel runId={runId} />;
}
