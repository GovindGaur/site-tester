'use client';

// The dashboard: every site you look after, and the runs behind them. Ported
// from public/dashboard.html, where it was called the backoffice — which is
// still the name `lib/` uses for this half of the app, as against the guest
// review page.
//
// Two things drove the original's structure and are preserved here:
//
//   - the table re-renders on a 2s timer, so anything a person has open or is
//     typing into must be tracked outside the markup or it silently collapses;
//   - one delegated click handler stood in for several hundred buttons. React
//     keeps handlers attached across re-renders, so each button now carries its
//     own — the delegation was a workaround for string rendering, not a design.
//
// The menu that used to live in this page's header is now AppShell's sidebar,
// shared with / and /compare. The panels are still this page's own state — the
// sidebar just calls back into it — and they are additionally addressable as
// /dashboard?panel=<id>, which is how the other two pages link to them.

import { useCallback, useEffect, useRef, useState } from 'react';
import { api, errorText, send } from '@/lib/api';
import { cx } from '@/lib/cx';
import { fmtDate } from '@/lib/format';
import { useZone } from '@/lib/tz';
import { Stamp, StampHint } from '@/components/Stamp';
import { DialogProvider, useDialog } from '@/components/Dialog';
import { LightboxProvider } from '@/components/Lightbox';
import { useAccess } from '@/components/shell/access';
import { AppShell } from '@/components/shell/AppShell';
import { Icon, type IconName } from '@/components/shell/Icons';
import { asPanelId, itemForPanel, panelAllowed, type PanelId } from '@/components/shell/nav';
import { ToastProvider, useToast } from '@/components/Toasts';
import {
  AlertsCell,
  CHECK_KEYS,
  checksForMode,
  compareHref,
  Delta,
  DOW,
  ModeCell,
  modeCrawls,
  ResultPill,
  ScheduleCell,
} from './SiteCells';
import RunScope from './RunScope';
import { HistoryPanel, TrendsPanel } from './SiteExpansions';
import { LibraryPanel, SiteTests } from './TestCases';
import { AllTestsPanel, MenuPanel, PasswordPanel, UsersPanel } from './AccountPanels';
import { Panel } from './Panel';
import { SettingsPanel } from './SettingsPanel';
import { GoogleSheetsPanel } from './GoogleSheetsPanel';
import { NotifyPanel } from './NotifyPanel';
import { ReviewsPanel } from './ReviewsPanel';
import type { PanelKind } from './RunPanels';
import type { AuthStatus, RunnerState, Site, SitesResponse, TrendRun } from '@/types';

const EMPTY_STATE: RunnerState = { running: null, queued: [] };

/** The three views a site row can expand into. One at a time — see `openRow`. */
type RowPanel = 'reports' | 'trends' | 'tests';

// The buttons that open them, in the order they appear on the row. `label` is
// what the button says; "Reports" was "Versions", which named the mechanism
// (each run bumps a version) rather than the thing you came for.
//
// `needs` names the area a button belongs to, if any — the same key
// lib/features.js uses. Reports is the dashboard's own and answers to nobody.
const ROW_PANELS: { key: RowPanel; label: string; needs?: string }[] = [
  { key: 'reports', label: 'Reports' },
  { key: 'trends', label: 'Trends', needs: 'trends' },
  // Test cases are one area rather than two: this panel's endpoints belong to
  // `library` (see FEATURES in lib/features.js), so with the Test library
  // switched off — or not granted to this account — the button could only ever
  // open a panel full of refusal.
  { key: 'tests', label: 'Tests', needs: 'library' },
];

// What each inline control's save is called. Every dropdown in a site row saves
// the moment you change it, with no Save button to press — so without a word
// back, the only evidence a change had landed was the value the control was
// already showing you. Keyed by the field name the API is patched with.
const PATCH_LABELS: Record<string, string> = {
  mode: 'Mode',
  maxPages: 'Max pages',
  schedule: 'Schedule',
  scheduleDow: 'Schedule',
  scheduleHour: 'Schedule',
  notify: 'Alerts',
  figmaUrl: 'Figma link',
};

/** What a patch should report once it lands, or null to stay quiet. */
function patchMessage(patch: Record<string, unknown>): string | null {
  // Pausing is a state you can see in the Result column, and it reads as a
  // state rather than a field that was "updated".
  if ('enabled' in patch) return patch.enabled ? 'Site resumed.' : 'Site paused.';
  const names = [...new Set(Object.keys(patch).map((k) => PATCH_LABELS[k]).filter(Boolean))];
  return names.length ? names.join(' and ') + ' updated.' : null;
}

// The heading each panel shows, kept word for word as it read when it was the
// panel card's own <h2>. The sidebar uses the shorter labels in nav.ts; this is
// the long form, and it goes in the page header now that there is one.
const PANEL_TITLES: Record<PanelId, string> = {
  reviewPanel: 'Visual feedback',
  notifyPanel: 'Alerts',
  gsPanel: 'Google Sheets',
  allTestsPanel: 'All test cases',
  libPanel: 'Shared test library',
  usersPanel: 'Users',
  menuPanel: 'Menu & access',
  settingsPanel: 'Settings',
  pwPanel: 'Change your password',
};

// Panels whose content goes inside the card's padded body box. The rest bring
// their own <div className="body"> (or their own layout) and would end up
// double-padded inside one.
const PADDED_PANELS = new Set<PanelId>([
  'reviewPanel',
  'notifyPanel',
  'gsPanel',
  'allTestsPanel',
  'menuPanel',
]);

// Panels that draw their own cards, and so get no card around them — one here
// would put a card inside a card. Settings is the only one: it configures two
// unrelated credentials, the mail server and the Figma token, and they are two
// things rather than one long one.
const SELF_CARDED_PANELS = new Set<PanelId>(['settingsPanel']);

const HOME_SUBTITLE = 'Every site you look after. Run QA on demand or on a schedule.';

// Which /guide section explains each panel — the "How to use this" link in the
// page header. The sites table itself is `automated-qa`.
const PANEL_GUIDE: Record<PanelId, string> = {
  reviewPanel: 'visual-feedback',
  notifyPanel: 'alerts',
  gsPanel: 'google-sheets',
  allTestsPanel: 'all-tests',
  libPanel: 'test-cases',
  usersPanel: 'users',
  menuPanel: 'menu-access',
  settingsPanel: 'settings',
  pwPanel: 'account',
};

export function DashboardPage() {
  return (
    <ToastProvider>
      <DialogProvider>
        <LightboxProvider>
          <Dashboard />
        </LightboxProvider>
      </DialogProvider>
    </ToastProvider>
  );
}

function Dashboard() {
  const toast = useToast();
  const { confirm } = useDialog();

  const [sites, setSites] = useState<Site[]>([]);
  const [state, setState] = useState<RunnerState>(EMPTY_STATE);
  const [loaded, setLoaded] = useState(false);
  const [ready, setReady] = useState(false); // session confirmed
  const [whoami, setWhoami] = useState('');
  // Set once the session is confirmed — decides whether Users and Menu & access
  // are offered at all. The server enforces this too; hiding them is tidiness.
  const [amSuperAdmin, setAmSuperAdmin] = useState(false);
  // Areas a super admin has switched off for everyone, straight from the session
  // reply. The sidebar is built from it, and it decides whether the badge count
  // below is worth asking for — its endpoint goes off with the panel it badges.
  const [hiddenMenu, setHiddenMenu] = useState<string[]>([]);
  // What this account was given — already every grantable area for a super
  // admin, so nothing here has to branch on the role.
  const [permissions, setPermissions] = useState<string[]>([]);
  const [reviewCount, setReviewCount] = useState(0);

  const [panel, setPanel] = useState<PanelId | null>(null);

  // Which panel each site row has open, and which run panels are open inside
  // Reports. These must be tracked here rather than left as DOM state: the
  // dashboard re-renders on a timer, and anything known only to the DOM would
  // silently collapse while you were still reading it.
  //
  // One entry per site, holding *which* panel — not three independent sets.
  // Reports, Trends and Tests were separately toggleable, so a row could have
  // all three stacked under it with nothing to say which button had produced
  // what. They are three views of one row, so they behave like tabs: opening one
  // closes the other two, and the button that opened it stays lit.
  const [openRow, setOpenRow] = useState<Record<number, RowPanel>>({});
  // Same shape, one level down: runId → which of that version's three panels is
  // showing. Was a Set of `kind:runId` keys, which let What changed, Test
  // results and Checklist all be open under one version at once.
  const [openRunPanel, setOpenRunPanel] = useState<Record<number, PanelKind>>({});
  // True while a test case is open in the inline editor. A background re-render
  // would throw away the edit in progress.
  const [editorOpen, setEditorOpen] = useState(false);

  const [runningIds, setRunningIds] = useState<Set<number>>(() => new Set());

  // Add-site form. The mode carries its own checks — a full crawl means the
  // full audit — so there is no separate tick state to hold here; see
  // checksForMode() in RunScope.
  const [form, setForm] = useState({
    url: '',
    name: '',
    mode: 'full',
    maxPages: '30',
    figmaUrl: '',
    checks: checksForMode('full'),
    schedule: 'off',
  });

  // siteId -> the /api/trends payload. Only the expanded Trends panel reads it
  // now — the row sparklines that also used it are gone, and with them the
  // per-site trend fetch the table fired on every load.
  const trendCache = useRef(new Map<number, { runs: TrendRun[] }>());

  const lastActiveKey = useRef('');
  const ticks = useRef(0);
  // The sites table's horizontal scroller — see toggleRow().
  const tableWrap = useRef<HTMLDivElement>(null);

  const fetchTrend = useCallback(async (siteId: number) => {
    const hit = trendCache.current.get(siteId);
    if (hit) return hit;
    const data = await api<{ runs: TrendRun[] }>('/api/trends/' + siteId + '?limit=30');
    trendCache.current.set(siteId, data);
    return data;
  }, []);

  const refresh = useCallback(async () => {
    try {
      const data = await api<SitesResponse>('/api/sites');
      setSites(data.sites);
      setState(data.state);
      setLoaded(true);
    } catch (e) {
      toast('Could not load sites: ' + errorText(e));
    }
  }, [toast]);

  /* ---------------- Polling ---------------- */

  const anyExpanded = () => Object.keys(openRow).length || Object.keys(openRunPanel).length;

  // True while a row's inline control has focus. Read straight off the document
  // because focus is a fact about the DOM, not about React state.
  const editingRow = () =>
    !!(document.activeElement && (document.activeElement as Element).closest('.sched')) || editorOpen;

  // Poll for run progress. When the set of active runs changes, the stored
  // last-run data has changed too — reload the table rather than just the strip.
  const poll = useCallback(async () => {
    try {
      const s = await api<RunnerState>('/api/runs/state');
      const key = (s.running ? s.running.runId : '') + '|' + s.queued.map((q) => q.siteId).join(',');
      // Refresh when a run starts or finishes, and every ~30s otherwise to keep
      // the "x minutes ago" column honest — but never on the timer alone while a
      // panel is open, since even a restored re-render flickers and moves scroll.
      const periodic = ++ticks.current % 15 === 0 && !anyExpanded();
      if (editingRow()) {
        // Don't re-render the table out from under someone typing in a row.
        lastActiveKey.current = key;
        setState(s);
        return;
      }
      if (key !== lastActiveKey.current || periodic) {
        lastActiveKey.current = key;
        await refresh();
      } else {
        setState(s);
      }
    } catch {
      /* transient — the next tick will retry */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refresh, openRow, openRunPanel, editorOpen]);

  const pollRef = useRef(poll);
  useEffect(() => {
    pollRef.current = poll;
  }, [poll]);

  /* ---------------- Badges ---------------- */

  // Open comments across every live review, shown in the nav so feedback doesn't
  // sit unnoticed until somebody thinks to look.
  const refreshReviewBadge = useCallback(async () => {
    try {
      const { count } = await api<{ count: number }>('/api/reviews-open-count');
      setReviewCount(count);
    } catch {
      /* transient — the next tick will retry */
    }
  }, []);

  // Confirm we're signed in (and show who as) before doing anything else.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const {
          user,
          needsSetup,
          hiddenMenu: hidden = [],
          permissions: granted = [],
        } = await api<AuthStatus>('/api/auth/status');
        if (!user) {
          location.replace(needsSetup ? '/setup' : '/login');
          return;
        }
        if (cancelled) return;
        const superAdmin = user.role === 'superadmin';
        setWhoami(user.username);
        setAmSuperAdmin(superAdmin);
        setHiddenMenu(hidden);
        setPermissions(granted);
        setReady(true);
        // Open a panel named in the query — that is how the sidebar reaches
        // these from / and /compare. Applied here rather than on mount because
        // a panel somebody may not have must not be openable by editing the
        // URL: the API refuses the calls inside it either way, but a panel that
        // can only fill in with errors is worse than one that never opened.
        const wanted = asPanelId(new URLSearchParams(location.search).get('panel'));
        if (
          wanted &&
          panelAllowed(wanted, { isSuperAdmin: superAdmin, hidden, permissions: granted })
        ) {
          setPanel(wanted);
        }
        // Read from the reply rather than from the state just set — that has not
        // landed yet. The count badges an item this account may not even have;
        // `granted` already covers every area for a super admin.
        const badge = (feature: string) =>
          !hidden.includes(feature) && (superAdmin || granted.includes(feature));
        if (badge('reviews')) await refreshReviewBadge();
        await refresh();
      } catch {
        location.replace('/login');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [refresh, refreshReviewBadge]);

  useEffect(() => {
    if (!ready) return;
    const t = setInterval(() => pollRef.current(), 2000);
    // Slow poll: unopened client feedback is not something anybody is counting
    // seconds for, and the dashboard already polls run state every two.
    const badges = setInterval(() => {
      const badge = (feature: string) =>
        !hiddenMenu.includes(feature) && (amSuperAdmin || permissions.includes(feature));
      if (badge('reviews')) refreshReviewBadge();
    }, 60000);
    return () => {
      clearInterval(t);
      clearInterval(badges);
    };
  }, [ready, amSuperAdmin, hiddenMenu, permissions, refreshReviewBadge]);

  /* ---------------- Actions ---------------- */

  // Every inline control in a site row lands here. It reported failures but said
  // nothing on success, and a <select> shows the option you picked whether or
  // not the request got anywhere — so a save that silently failed and a save
  // that worked looked identical. Now it confirms, naming the field.
  const patchSite = useCallback(
    async (id: number, patch: Record<string, unknown>) => {
      try {
        await send('/api/sites/' + id, 'PATCH', patch);
        // Changing the mode rewrites the site's check categories with it, and
        // the stored per-run scores change shape once a category goes on or
        // off — so the cached trend is no longer the whole picture. This was
        // the check chips' job before the mode absorbed them.
        if ('mode' in patch) trendCache.current.delete(id);
        await refresh();
        const msg = patchMessage(patch);
        if (msg) toast(msg, true);
      } catch (e) {
        toast(errorText(e));
      }
    },
    [refresh, toast]
  );

  async function addSite(e: React.FormEvent) {
    e.preventDefault();
    try {
      await send('/api/sites', 'POST', {
        url: form.url.trim(),
        name: form.name.trim(),
        maxPages: form.maxPages,
        // Sent as the flat fields the API has always taken, so deriving them
        // from the mode stays a front-end concern and the endpoint is
        // unchanged. checksForMode() already excludes anything the mode drops,
        // so the row records what the run will actually do.
        ...Object.fromEntries(CHECK_KEYS.map((k) => [k, !!form.checks[k]])),
        mode: form.mode,
        // Only meaningful in page mode, and the server clears it on empty, so a
        // link typed and then switched away from is not quietly kept.
        figmaUrl: form.mode === 'page' ? form.figmaUrl.trim() : '',
        schedule: form.schedule,
      });
      setForm((f) => ({ ...f, url: '', name: '', figmaUrl: '' }));
      await refresh();
      toast('Site added.', true);
    } catch (err) {
      toast(errorText(err));
    }
  }

  async function runAll() {
    try {
      const { started } = await send<{ started: unknown[] }>('/api/runs/all', 'POST');
      toast(started.length ? `Queued ${started.length} site(s).` : 'Nothing to queue.', !!started.length);
      await refresh();
    } catch (e) {
      toast(errorText(e));
    }
  }

  async function runSite(id: number) {
    setRunningIds((prev) => new Set(prev).add(id));
    try {
      await send('/api/sites/' + id + '/run', 'POST');
      await refresh();
    } catch (err) {
      toast(errorText(err));
    } finally {
      setRunningIds((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }
  }

  async function deleteSite(s: Site) {
    const ok = await confirm({
      title: 'Delete ' + s.name + '?',
      // Everything named here really does go: runs, test_cases, reviews and
      // review_labels all cascade from sites(id), and run_issues and a review's
      // comments cascade from those in turn. Any review link handed out for
      // this site stops working, which is the part that surprises people.
      body:
        'Its test cases, every run it has recorded, and any review links shared for ' +
        'it all go with it. This cannot be undone.',
      confirmLabel: 'Delete site',
      danger: true,
    });
    if (!ok) return;
    try {
      await api('/api/sites/' + s.id, { method: 'DELETE' });
      setOpenRow(({ [s.id]: _gone, ...rest }) => rest);
      await refresh();
    } catch (err) {
      toast(errorText(err));
    }
  }

  /**
   * Open one of a row's three panels, or close it if it is the one already open.
   * Whatever else that row had open is replaced, not stacked underneath.
   *
   * Also scrolls the table back to its left edge on the way, because the panel
   * spans all thirteen columns and so starts at that edge — while the buttons
   * that open it are pinned to the right of a table wider than the screen. You
   * are therefore usually scrolled away from the panel when you click, and
   * without this it appears to open empty.
   */
  const toggleRow = useCallback((id: number, which: RowPanel) => {
    setOpenRow((prev) => {
      if (prev[id] === which) {
        const { [id]: _closing, ...rest } = prev;
        return rest;
      }
      if (tableWrap.current) tableWrap.current.scrollLeft = 0;
      return { ...prev, [id]: which };
    });
  }, []);

  /** Same one-at-a-time rule as the row panels, applied within one version. */
  const toggleRunPanel = useCallback((kind: PanelKind, runId: number) => {
    setOpenRunPanel((prev) => {
      if (prev[runId] === kind) {
        const { [runId]: _closing, ...rest } = prev;
        return rest;
      }
      return { ...prev, [runId]: kind };
    });
  }, []);

  // Back to the sites list: every panel shut, main content restored. An account
  // panel takes over the page — the sites table underneath is just noise you
  // have to scroll past to reach it.
  const togglePanel = useCallback(
    (id: PanelId | null) => setPanel((cur) => (id === null || cur === id ? null : id)),
    []
  );

  // Keep the address bar honest about which panel is open, so the page can be
  // linked to and reloaded onto the same view. replaceState rather than push:
  // opening four panels in a row must not mean pressing Back four times to
  // leave the dashboard — that was never how these behaved.
  useEffect(() => {
    if (!ready) return;
    const url = new URL(location.href);
    if (panel) url.searchParams.set('panel', panel);
    else url.searchParams.delete('panel');
    if (url.href !== location.href) history.replaceState(null, '', url);
  }, [panel, ready]);

  const activeIds = new Set<number>();
  if (state.running) activeIds.add(state.running.siteId);
  state.queued.forEach((q) => activeIds.add(q.siteId));

  // One card, whichever panel is open — the nine of these were the same
  // <Panel><div className="body"> scaffolding nine times over.
  const panelBody =
    panel === 'reviewPanel' ? (
      <ReviewsPanel sites={sites} onCountChanged={refreshReviewBadge} />
    ) : panel === 'notifyPanel' ? (
      <NotifyPanel sites={sites} onPatchSite={patchSite} />
    ) : panel === 'gsPanel' ? (
      <GoogleSheetsPanel />
    ) : panel === 'allTestsPanel' ? (
      <AllTestsPanel />
    ) : panel === 'libPanel' ? (
      <LibraryPanel sites={sites} onApplied={refresh} onEditing={setEditorOpen} />
    ) : panel === 'usersPanel' ? (
      <UsersPanel />
    ) : panel === 'menuPanel' ? (
      <MenuPanel hidden={hiddenMenu} onChanged={setHiddenMenu} />
    ) : panel === 'settingsPanel' ? (
      <SettingsPanel />
    ) : panel === 'pwPanel' ? (
      <PasswordPanel />
    ) : null;

  return (
    <AppShell
      active="dashboard"
      title={panel ? PANEL_TITLES[panel] : 'Automated QA'}
      subtitle={panel ? itemForPanel(panel)?.hint : HOME_SUBTITLE}
      guide={panel ? PANEL_GUIDE[panel] : 'automated-qa'}
      session={
        whoami
          ? { username: whoami, isSuperAdmin: amSuperAdmin, hidden: hiddenMenu, permissions }
          : null
      }
      badges={{ reviews: reviewCount }}
      activePanel={panel}
      onPanel={togglePanel}
    >
      {/* An open panel takes over the page, as it always has — the sites table
          underneath is only something to scroll past. What is new is that the
          page header above names the panel, so the card no longer repeats the
          title the header already carries. */}
      <div
        className="wrap"
        id="accountWrap"
        style={{ display: panel ? 'block' : 'none', paddingBottom: panel ? undefined : 0 }}
      >
        {panel && panelBody ? (
          SELF_CARDED_PANELS.has(panel) ? (
            panelBody
          ) : (
            <Panel>
              {PADDED_PANELS.has(panel) ? <div className="body">{panelBody}</div> : panelBody}
            </Panel>
          )
        ) : null}
      </div>

      <div className="wrap" id="mainWrap" style={{ display: panel ? 'none' : '' }}>
        <Kpis sites={sites} state={state} loaded={loaded} />

        <Panel
          title="Add a site"
          icon="plus"
          note="Crawl depth, schedule, and what each run checks"
        >
          <div className="body">
            {/* Eleven controls in one unlabelled row, two of them placeholders
                doing a label's job, and the five extra checks reading as five
                unrelated switches. Same eleven controls, same ids, same
                handlers — grouped, and each group says what it is for. */}
            {/* Three column layouts, one per shape the form takes: with Max
                pages, without it, and page mode — which drops Max pages but
                gains the Figma link, so it needs its own five tracks rather than
                no-maxpages' four. One class at a time, so the rules never have
                to out-specify each other. */}
            <form
              className={
                'add addsite' +
                (modeCrawls(form.mode) ? '' : form.mode === 'page' ? ' with-figma' : ' no-maxpages')
              }
              id="addForm"
              onSubmit={addSite}
            >
              <div className="fieldset as-url">
                <label className="fieldset-label" htmlFor="url">
                  Site URL
                </label>
                <input
                  type="url"
                  id="url"
                  placeholder="https://example.com"
                  required
                  autoComplete="off"
                  value={form.url}
                  onChange={(e) => setForm({ ...form, url: e.target.value })}
                />
              </div>
              {/* Straight after the Site URL, because the two are a pair: this
                  mode audits one page and that page has one design. Sat after
                  Mode until it was pointed out that a reader had to cross the
                  whole form to connect them. */}
              {/* The design the page is compared against. Optional — a page-mode
                  site is a perfectly good single-page audit without one, and the
                  link can be pasted onto the row later. */}
              {form.mode === 'page' ? (
                <div className="fieldset as-figma">
                  <label className="fieldset-label" htmlFor="figmaUrl">
                    Figma share link
                  </label>
                  <input
                    type="url"
                    id="figmaUrl"
                    placeholder="Optional — https://figma.com/design/…"
                    autoComplete="off"
                    value={form.figmaUrl}
                    onChange={(e) => setForm({ ...form, figmaUrl: e.target.value })}
                  />
                </div>
              ) : null}
              <div className="fieldset as-name">
                <label className="fieldset-label" htmlFor="name">
                  Name
                </label>
                <input
                  type="text"
                  className="name"
                  id="name"
                  placeholder="Optional"
                  autoComplete="off"
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                />
              </div>
              <div className="fieldset">
                <span className="fieldset-label">Mode</span>
                <RunScope
                  mode={form.mode}
                  label="Mode"
                  onChange={({ mode, checks }) => setForm({ ...form, mode, checks })}
                />
              </div>
              {/* Only a crawling mode honours this, so it is not offered for the
                  one that visits a single URL — the same rule ModeCell applies
                  in a site row. */}
              {modeCrawls(form.mode) ? (
                <div className="fieldset">
                  <label className="fieldset-label" htmlFor="maxPages">
                    Max pages
                  </label>
                  <input
                    type="number"
                    id="maxPages"
                    min="1"
                    max="100000"
                    value={form.maxPages}
                    onChange={(e) => setForm({ ...form, maxPages: e.target.value })}
                  />
                </div>
              ) : null}
              <div className="fieldset">
                <label className="fieldset-label" htmlFor="schedule">
                  Schedule
                </label>
                <select
                  id="schedule"
                  value={form.schedule}
                  onChange={(e) => setForm({ ...form, schedule: e.target.value })}
                >
                  <option value="off">Off</option>
                  <option value="hourly">Hourly</option>
                  <option value="daily">Daily</option>
                  <option value="weekly">Weekly</option>
                </select>
              </div>
              <div className="as-go">
                <button type="submit">+ Add site</button>
              </div>
            </form>
          </div>
        </Panel>

        <Activity state={state} />

        <div className="panel">
          <h2>
            <span className="flex min-w-0 items-center gap-2.5">
              <span className="grid size-6 shrink-0 place-items-center rounded-md bg-lime-100 text-lime-800">
                <Icon name="globe" className="size-3.5" />
              </span>
              <span>
                Sites{' '}
                <span className="muted" id="siteCount">
                  {sites.length ? '(' + sites.length + ')' : ''}
                </span>
              </span>
            </span>
            <span className="panel-tools">
              <button className="ghost sm" id="refresh" type="button" onClick={refresh}>
                ↻ Refresh
              </button>
              <button className="sm" id="runAll" type="button" onClick={runAll}>
                ▶ Run all
              </button>
            </span>
          </h2>
          {/* Thirteen columns. Below roughly 1300px they used to squeeze into
              unreadable slivers; the card now keeps its shape and the table
              scrolls sideways inside it. */}
          <div className="tablewrap tablewrap-sites" ref={tableWrap}>
          <table>
            <thead>
              <tr>
                <th>Site</th>
                <th>Version</th>
                <th>Mode</th>
                <th>Schedule</th>
                <th title="Where a run's findings are sent. Needs a webhook under Alerts.">Alerts</th>
                <th>
                  Last run
                  <StampHint />
                </th>
                <th>Result</th>
                {/* Centred, with the two delta columns tinted in the cells
                    below: three narrow numeric columns wedged between wide
                    text ones read as part of whichever neighbour they are
                    left-aligned against. */}
                <th className="num text-center">Issues</th>
                <th className="num text-center">Fixed</th>
                <th className="num text-center">New</th>
                <th style={{ textAlign: 'right' }}>Actions</th>
              </tr>
            </thead>
            <tbody id="rows">
              {!loaded ? (
                <tr>
                  <td colSpan={13} className="empty">
                    Loading…
                  </td>
                </tr>
              ) : !sites.length ? (
                <tr>
                  <td colSpan={13} className="empty">
                    <b>No sites yet.</b>
                    <div>
                      Add one with the form above and it will appear here, ready to run on demand or
                      on a schedule.
                    </div>
                  </td>
                </tr>
              ) : (
                sites.map((s) => (
                  <SiteRow
                    key={s.id}
                    s={s}
                    active={activeIds.has(s.id)}
                    starting={runningIds.has(s.id)}
                    openPanel={openRow[s.id] ?? null}
                    openRunPanel={openRunPanel}
                    onTogglePanel={toggleRow}
                    onToggleRunPanel={toggleRunPanel}
                    onPatch={patchSite}
                    onRun={runSite}
                    onDelete={deleteSite}
                    onRefresh={refresh}
                    onEditing={setEditorOpen}
                    onBadMaxPages={() => toast('Max pages must be between 1 and 100000.')}
                    fetchTrend={fetchTrend}
                  />
                ))
              )}
            </tbody>
          </table>
          </div>
        </div>
      </div>
    </AppShell>
  );
}

/* ---------------- The summary cards ----------------
   Four numbers across the top of the sites view.

   Every one of them is derived from what the page already holds — the sites
   list and the runner state — so the strip costs no request and cannot fall out
   of step with the table underneath it. That constraint is also why the four
   are what they are: "overall health score" in the design this follows is a
   figure nothing here measures, so this card answers the question the data can
   answer, which is how many sites' most recent run passed. A number that looks
   authoritative and is made up is worse than no card. */

const TILE: Record<string, string> = {
  lime: 'bg-lime-50 text-lime-800',
  emerald: 'bg-emerald-50 text-emerald-600',
  blue: 'bg-blue-50 text-blue-600',
  amber: 'bg-amber-50 text-amber-600',
};

const NOTE: Record<string, string> = {
  ok: 'text-emerald-600',
  warn: 'text-amber-600',
  quiet: 'text-neutral-500',
};

function Kpi({
  label,
  value,
  unit,
  note,
  noteTone = 'quiet',
  icon,
  tone,
}: {
  label: string;
  value: React.ReactNode;
  /** The smaller half of the figure — "/ 4 sites", "of 12". */
  unit?: string;
  /**
   * A node rather than a string, for the Test runs tile alone: its note ends in
   * a date, and a date is a <Stamp> now — it carries its own hover and its own
   * underline. This used to be a string beside a `noteTitle`, which put the
   * hover on the whole line and so could not mark the part that had one.
   */
  note: React.ReactNode;
  noteTone?: keyof typeof NOTE;
  icon: IconName;
  tone: keyof typeof TILE;
}) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-xl border border-neutral-200 bg-white p-4 shadow-[0_1px_2px_rgba(23,23,23,.05)]">
      <div className="min-w-0">
        <p className="m-0 text-[11px] font-semibold tracking-wider text-neutral-500 uppercase">
          {label}
        </p>
        <p className="m-0 mt-1 truncate text-2xl font-bold text-neutral-900">
          {value}
          {unit ? <span className="ml-1 text-xs font-normal text-neutral-400">{unit}</span> : null}
        </p>
        <p className={cx('m-0 mt-1 truncate text-[11px] font-medium', NOTE[noteTone])}>{note}</p>
      </div>
      <span className={cx('grid size-10 shrink-0 place-items-center rounded-lg', TILE[tone])}>
        <Icon name={icon} className="size-[18px]" />
      </span>
    </div>
  );
}

/**
 * When the scheduler would next pick this site up, or null if it never will.
 *
 * Mirrors isDue() in lib/runner.js, including its guards: a daily site that has
 * already run inside today's window waits for tomorrow's, not for the next time
 * the clock passes the hour.
 *
 * Both sides read the hour off a local clock — the runner's is the server's,
 * this one is the browser's. On a single-machine install they are the same
 * clock, and the rest of the UI already treats them as one: the Schedule column
 * offers a bare "03:00" that the server reads in its own zone. If the two ever
 * do part company, this line is an estimate and the runner is the authority.
 */
function nextRunAt(s: Site, now: Date): Date | null {
  if (!s.enabled || !s.schedule || s.schedule === 'off') return null;
  const last = s.last_started_at ? new Date(s.last_started_at).getTime() : null;
  const HOUR = 3600e3;
  const DAY = 24 * HOUR;

  if (s.schedule === 'hourly') {
    return new Date(Math.max(now.getTime(), (last ?? 0) + 55 * 60e3));
  }

  // The scheduled slot on a given day. setHours() rather than arithmetic, so a
  // day that is 23 or 25 hours long still lands on the stated hour.
  const slotOn = (ms: number) => {
    const d = new Date(ms);
    d.setHours(s.schedule_hour, 0, 0, 0);
    return d;
  };

  if (s.schedule === 'daily') {
    let when = slotOn(now.getTime());
    if (when <= now) when = slotOn(when.getTime() + DAY);
    while (last !== null && when.getTime() - last < 23 * HOUR) {
      when = slotOn(when.getTime() + DAY);
    }
    return when;
  }

  if (s.schedule === 'weekly') {
    let when = slotOn(now.getTime() + ((s.schedule_dow - now.getDay() + 7) % 7) * DAY);
    if (when <= now) when = slotOn(when.getTime() + 7 * DAY);
    while (last !== null && when.getTime() - last < 6 * DAY) {
      when = slotOn(when.getTime() + 7 * DAY);
    }
    return when;
  }
  return null;
}

/** "today 03:00", "tomorrow 00:00", "Mon 03:00" — near dates said in words. */
function whenWords(d: Date, now: Date): string {
  const hhmm =
    String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  const day = d.toDateString();
  if (day === now.toDateString()) return 'today ' + hhmm;
  if (day === new Date(now.getTime() + 864e5).toDateString()) return 'tomorrow ' + hhmm;
  return DOW[d.getDay()] + ' ' + hhmm;
}

function Kpis({ sites, state, loaded }: { sites: Site[]; state: RunnerState; loaded: boolean }) {
  // No useZone() here any more: the Test runs tile's "Last run <date>" is a
  // <Stamp>, which subscribes itself. See the note in Stamp.tsx. whenWords on
  // the Scheduled tile is not a reason to keep it — that one reads the
  // browser's own clock on purpose, as the note in tz.ts explains.
  const now = new Date();

  const paused = sites.filter((s) => !s.enabled).length;

  // Rated = has ever run. A run that fell over is not a pass, and its
  // last_overall is null, so it counts against the figure rather than being
  // quietly left out of it.
  const rated = sites.filter((s) => s.last_run_id != null);
  const passing = rated.filter((s) => s.last_overall === 'PASS').length;
  const health = rated.length ? Math.round((passing / rated.length) * 100) : null;

  const running = state.running;
  const queued = state.queued.length;
  const lastStart = sites
    .map((s) => s.last_started_at)
    .filter(Boolean)
    .sort()
    .pop();

  const scheduled = sites.filter((s) => s.enabled && s.schedule && s.schedule !== 'off');
  const next = scheduled
    .map((s) => nextRunAt(s, now))
    .filter((d): d is Date => d !== null)
    .sort((a, b) => a.getTime() - b.getTime())[0];

  return (
    <section className="mb-6 grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
      <Kpi
        label="Monitored sites"
        value={loaded ? sites.length : '—'}
        note={
          !loaded
            ? 'Loading…'
            : !sites.length
              ? 'Add one below to start'
              : paused
                ? paused + (paused === 1 ? ' site paused' : ' sites paused')
                : 'All running'
        }
        noteTone={paused ? 'warn' : 'ok'}
        icon="globe"
        tone="lime"
      />
      <Kpi
        label="Last run passed"
        value={health === null ? '—' : health + '%'}
        note={
          health === null
            ? 'Nothing has run yet'
            : `${passing} of ${rated.length} site${rated.length === 1 ? '' : 's'}`
        }
        noteTone={health === null ? 'quiet' : health === 100 ? 'ok' : 'warn'}
        icon="pulse"
        tone="emerald"
      />
      <Kpi
        label="Test runs"
        value={running ? 'Running' : queued ? 'Queued' : 'Ready'}
        note={
          running
            ? running.name + ' · ' + (running.phase || 'starting')
            : queued
              ? queued + ' waiting to start'
              : lastStart
                ? // The <Stamp> wraps the date alone and not the whole note, so
                  // the dotted "there is more here" rule sits under the abbreviated
                  // time rather than under the words "Last run", which have nothing
                  // more behind them.
                  <>Last run <Stamp iso={lastStart} form="short" /></>
                : 'No runs yet'
        }
        noteTone={running || queued ? 'ok' : 'quiet'}
        icon="chip"
        tone="blue"
      />
      <Kpi
        label="Scheduled"
        value={scheduled.length}
        unit={'of ' + sites.length}
        note={next ? 'Next: ' + whenWords(next, now) : 'Nothing scheduled'}
        noteTone={next ? 'ok' : 'quiet'}
        icon="calendar"
        tone="amber"
      />
    </section>
  );
}

/* ---------------- The activity strip ---------------- */

function Activity({ state }: { state: RunnerState }) {
  // No useZone() here any more: "started <date>" on the running bar is a
  // <Stamp>, which subscribes itself. See the note in Stamp.tsx.
  const log = useRef<HTMLDivElement>(null);
  const lines = state.running?.log || [];

  useEffect(() => {
    const el = log.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lines]);

  if (!state.running && !state.queued.length) return null;

  const r = state.running;
  return (
    <div className="panel" id="activityPanel">
      <h2>
        <span className="flex min-w-0 items-center gap-2.5">
          <span className="grid size-6 shrink-0 place-items-center rounded-md bg-lime-100 text-lime-800">
            <Icon name="pulse" className="size-3.5" />
          </span>
          <span>Activity</span>
        </span>
      </h2>
      <div className="body">
        <div className="runbar on" id="runbar">
          {r ? (
            <>
              <span className="spin" />
              <span>
                <b>{r.name}</b> {r.version ? <span className="ver">v{r.version}</span> : null} —{' '}
                {r.phase || 'Running'} · {r.pagesDone} page{r.pagesDone === 1 ? '' : 's'} · started{' '}
                <Stamp iso={r.startedAt} />{' '}
                <span className="muted">({r.trigger})</span>
              </span>
            </>
          ) : (
            <span className="muted">Waiting to start…</span>
          )}
          {state.queued.map((q) => (
            <span className="qchip" key={q.siteId}>
              queued: {q.name}
            </span>
          ))}
        </div>
        <div
          className="runlog"
          id="runlog"
          ref={log}
          style={{ display: r && lines.length ? 'block' : 'none' }}
        >
          {lines.map((l, i) => (
            <div className={l.level} key={i}>
              {l.msg}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/* ---------------- One site ---------------- */

interface SiteRowProps {
  s: Site;
  active: boolean;
  starting: boolean;
  openPanel: RowPanel | null;
  openRunPanel: Record<number, PanelKind>;
  onTogglePanel: (id: number, which: RowPanel) => void;
  onToggleRunPanel: (kind: PanelKind, runId: number) => void;
  onPatch: (id: number, patch: Record<string, unknown>) => void;
  onRun: (id: number) => void;
  onDelete: (s: Site) => void;
  onRefresh: () => Promise<void>;
  onEditing: (open: boolean) => void;
  onBadMaxPages: () => void;
  fetchTrend: (siteId: number) => Promise<{ runs: TrendRun[] }>;
}

function SiteRow(p: SiteRowProps) {
  const { s } = p;
  // Kept where the other rows dropped theirs. The Last run cell is a <Stamp>,
  // which subscribes to the UK/India switch itself and would not need this —
  // but that cell is the one passing its own `hover`, and the fmtDate() that
  // builds it runs *here*. Without the subscription the date would follow the
  // toggle and the tooltip behind it would not. Asked in the row rather than
  // one level up so it survives someone wrapping this in memo().
  useZone();
  // Which of the three this account may actually open. Asked here rather than
  // threaded down from the dashboard: `can()` is a context read, and the answer
  // is only ever wanted at the button.
  const { can } = useAccess();
  const panels = ROW_PANELS.filter((v) => !v.needs || can(v.needs));
  // An open panel whose area has just gone is treated as closed. Switching the
  // area off is done from Menu & access, which hands the new list straight back
  // to this page rather than waiting for a reload (see MenuPanel's onChanged) —
  // so it lands on rows that are still expanded underneath the panel, and one
  // of them must not come back showing a panel with no button above it.
  const openPanel = panels.some((v) => v.key === p.openPanel) ? p.openPanel : null;
  return (
    <>
      <tr className="site">
        <td>
          <div className="flex items-center gap-2.5">
            {/* The site's initial on a lime tile. Eleven columns of text and
                numbers gave the eye nothing to count rows by; this is the
                anchor each row starts from. Decorative — the name is right
                beside it — so it is hidden from a screen reader.
                28px and a 10px gutter rather than 32/12: this table is already
                wider than the card it sits in, and every pixel here is one the
                numeric columns lose. */}
            <span
              className="grid size-7 shrink-0 place-items-center rounded-lg bg-brand-accent text-[11px] font-bold text-brand-dark shadow-sm shadow-lime-700/25"
              aria-hidden="true"
            >
              {(s.name || s.url || '?').replace(/^https?:\/\//, '').slice(0, 1).toUpperCase()}
            </span>
            <div className="min-w-0">
              <div className="sname">{s.name}</div>
              <div className="surl" title={s.url}>
                <a href={s.url} target="_blank" rel="noopener">
                  {s.url}
                </a>
              </div>
            </div>
          </div>
        </td>
        <td>
          {s.last_version ? <span className="ver">v{s.last_version}</span> : <span className="muted">—</span>}
        </td>
        <td>
          <ModeCell s={s} onPatch={p.onPatch} onBadValue={p.onBadMaxPages} />
        </td>
        <td>
          <ScheduleCell s={s} onPatch={p.onPatch} />
        </td>
        <td>
          <AlertsCell s={s} onPatch={p.onPatch} />
        </td>
        {/* The date has spaces in it and this column is sized to its header, so
            without this it wraps mid-date. The full timestamp stays on the
            tooltip — this column gives you the day at a glance, and the seconds
            only matter when you're pinning down a particular run. */}
        {/* A step down in size, and figures rather than proportional digits: a
            full date is some 80px wider than the "6d ago" this column used to
            hold, which is enough to push Fixed/New off the end of the card on a
            1900px window. At 12px it fits again, and the column reads as the
            secondary thing it is — while `tabular-nums` keeps every row's date
            in the same vertical columns, which is most of why a date column is
            scannable at all. */}
        <td className="whitespace-nowrap text-xs tabular-nums text-neutral-500">
          <Stamp
            iso={s.last_started_at}
            fallback="never"
            hover={fmtDate(s.last_started_at)}
          />
        </td>
        <td>
          <ResultPill s={s} active={p.active} />
        </td>
        <td className="num text-center">{s.last_issue_count ?? '—'}</td>
        {/* The tint is on the cell rather than on the number, so an empty
            fixed/new column still reads as that column. It survives the row's
            hover on purpose — these two are what you scan a version's line for,
            and having them go grey under the pointer took the colour away at
            exactly the moment you were pointing at it. */}
        <td className="num bg-emerald-50/60 text-center">
          <Delta n={s.last_fixed_issues} kind="fixed" />
        </td>
        <td className="num bg-rose-50/60 text-center">
          <Delta n={s.last_new_issues} kind="added" />
        </td>
        <td>
          <div className="acts">
            <button
              className="sm"
              disabled={p.active || !s.enabled || p.starting}
              onClick={() => p.onRun(s.id)}
            >
              ▶ Run
            </button>
            {/* Three views of this row, one at a time. `aria-expanded` says the
                button controls the panel below; `on` is what makes the open one
                look open, which is the part that was missing. */}
            {panels.map((v) => {
              const open = openPanel === v.key;
              return (
                <button
                  key={v.key}
                  className={open ? 'ghost sm on' : 'ghost sm'}
                  aria-expanded={open}
                  onClick={() => p.onTogglePanel(s.id, v.key)}
                >
                  {v.label}
                </button>
              );
            })}
            {/* Only where a design can be attached. An anchor rather than a
                button because it is a link to another page, and Manual QA reads
                both boxes straight off the query string — so the whole of the
                Figma integration is this href. */}
            {(s.mode || 'full') === 'page' ? (
              <a
                className="ghost sm"
                href={compareHref(s)}
                title={
                  s.figma_url
                    ? 'Open this page beside its Figma design'
                    : 'Open this page in Manual QA — add a Figma link on this row to fill the design side too'
                }
              >
                Compare
              </a>
            ) : null}
            <button className="ghost sm" onClick={() => p.onPatch(s.id, { enabled: !s.enabled })}>
              {s.enabled ? 'Pause' : 'Resume'}
            </button>
            <button className="danger sm" onClick={() => p.onDelete(s)}>
              Delete
            </button>
          </div>
        </td>
      </tr>

      {/* One row, because only one panel can be open. Three stacked `hist` rows
          were what let Reports, Trends and Tests pile up under a single site. */}
      {openPanel ? (
        <tr className="hist">
          <td colSpan={13}>
            <div className="histwrap">
              {openPanel === 'trends' ? (
                <TrendsPanel siteId={s.id} fetchTrend={p.fetchTrend} />
              ) : openPanel === 'tests' ? (
                <SiteTests siteId={s.id} onEditing={p.onEditing} />
              ) : (
                <HistoryPanel
                  siteId={s.id}
                  openRunPanel={p.openRunPanel}
                  onTogglePanel={p.onToggleRunPanel}
                  onRefresh={p.onRefresh}
                />
              )}
            </div>
          </td>
        </tr>
      ) : null}
    </>
  );
}
