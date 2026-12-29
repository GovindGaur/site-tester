'use client';

// The frame every signed-in page sits in: a categorised left sidebar, and a main
// column with one page header at the top of it.
//
// It replaces three hand-rolled page headers that each carried their own copy of
// the menu — in a different order, with a different subset of the links, and in
// one case as inline styles. There is now one list (see nav.ts) and one set of
// active/hover rules, so an item cannot look or behave differently depending on
// which page you reached it from.
//
// Session and badge counts work two ways on purpose:
//   - `session` left undefined  → the shell fetches auth status and the badge
//     counts itself. That is how / and /compare get a filled-in sidebar without
//     either page having to learn about roles.
//   - `session` passed (even as null) → the caller owns it. The dashboard
//     already asks /api/auth/status to decide whether to render at all, so it
//     hands the answer down rather than making the same request twice.
//
// ---------------- Where the frame's CSS went ----------------
//
// The sidebar, the drawer, the collapsed rail and the page header are Tailwind
// utilities on the markup below. They used to be ~230 lines of shell.css, and
// the reason for moving them is that their states were already here: `rail`,
// `drawerOpen` and `mobile` are React state, and `.shell-rail .nav-label
// { display: none }` described that state a second time, in another file, in
// another language. Two of the bugs that file's comments record are exactly
// that — a rule that agreed with the JavaScript when it was written and did not
// after.
//
// `shell`, `shell-fill`, `shell-nav`, `shell-topbar` and `shell-scrim` are kept
// as hooks. /compare's stylesheet reasons about the first two, and all five are
// what make the frame findable in devtools. Nothing styles them.
//
// Two rules for editing the class lists, both learned the hard way:
//
//   - Never put two utilities for the same property in one className. `px-3`
//     and `px-0` do not resolve by the order you typed them — Tailwind emits
//     utilities in its own order — so a conditional pair has to be written as
//     one ternary that yields one or the other, never as a base plus an
//     override.
//   - State the resets. Tailwind's preflight is not loaded (see tailwind.css),
//     so `h2` still has its browser margins and `ul` still has its bullets:
//     `m-0`, `list-none`, `p-0` are load-bearing here, not decoration.

import { useCallback, useEffect, useState } from 'react';
import { sendJson } from '@/lib/api';
import { cx } from '@/lib/cx';
import { ZONE_LEFT, ZONE_RIGHT, setZone, useZone } from '@/lib/tz';
import { AccessProvider } from './access';
import { GuideLink } from '@/components/guide/GuideLink';
import { Brand } from './Brand';
import { Icon } from './Icons';
import {
  ACCOUNT_ITEMS,
  visibleGroups,
  visibleItems,
  type NavAccess,
  type NavItem,
  type PanelId,
} from './nav';
import type { AuthStatus } from '@/types';

export interface ShellSession {
  username: string;
  isSuperAdmin: boolean;
  /**
   * Feature keys switched off install-wide — `hiddenMenu` from
   * /api/auth/status. Optional so a caller that has not been taught about it
   * yet still compiles, and reads as "nothing hidden".
   */
  hidden?: string[];
  /**
   * The grantable areas this account holds — `permissions` from the same reply,
   * already every one of them for a super admin. Absent reads as none, so a
   * caller that has not been taught about grants shows the plain menu rather
   * than the full one.
   */
  permissions?: string[];
}

export interface ShellBadges {
  reviews?: number;
}

export interface AppShellProps {
  /** `key` of the NAV_GROUPS item this page is. */
  active: string;
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  /** Buttons for the right of the page header. */
  actions?: React.ReactNode;
  /**
   * The /guide section that explains this page, e.g. `manual-qa`. Draws the
   * "How to use this" link at the right of the header, so each page names its
   * section once instead of placing a link of its own.
   */
  guide?: string;
  /**
   * Give the main column the viewport's height instead of letting it grow. Only
   * /compare wants this — its two panes and draggable divider fill the screen
   * and scroll inside themselves.
   */
  fill?: boolean;
  session?: ShellSession | null;
  badges?: ShellBadges;
  /** Which dashboard panel is open, when the caller is the dashboard. */
  activePanel?: PanelId | null;
  /**
   * Passed by the dashboard only. Its presence is what turns panel items from
   * links into in-page toggles.
   */
  onPanel?: (id: PanelId | null) => void;
  children: React.ReactNode;
}

const COLLAPSE_KEY = 'st.sidebarCollapsed';
// Kept in step with --breakpoint-nav in tailwind.css, which is where the CSS
// half of the same decision lives. The two must agree to the pixel: between
// them, this file would think it was on a desktop while the stylesheet had
// already slid the sidebar off the screen.
const MOBILE_QUERY = '(max-width: 1000px)';

/* ---------------- Sidebar item classes ----------------
   Out here rather than inline: each is used by three of the four branches in
   renderItem(), and a menu whose items are styled from four separate string
   literals is a menu that drifts. */

const ITEM_BASE =
  'group relative m-0 flex w-full cursor-pointer items-center rounded-lg border text-left ' +
  'text-[13.5px] font-medium whitespace-nowrap no-underline transition-colors ' +
  'focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand-accent';
const ITEM_IDLE =
  'border-transparent bg-transparent text-neutral-300 hover:bg-brand-surface hover:text-white';
// Three cues, not one — lime fill, lime border, brighter and heavier text —
// so the current item survives being read at a glance, in a screenshot, or
// without colour.
const ITEM_ON = 'border-brand-accent/25 bg-brand-accent/15 font-semibold text-brand-accent';

// `bg-transparent` and `p-0` are not spare. dashboard.css styles bare `button`
// with the accent fill and 9px/18px padding, and while a utility outranks it on
// layer order, that only holds for properties a utility actually names.
const ACCOUNT_BTN =
  'grid size-8 shrink-0 cursor-pointer place-items-center rounded-md border-0 bg-transparent p-0 ' +
  'text-neutral-400 transition-colors hover:bg-brand-dark ' +
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-accent';

/* ---------------- The zone switch ----------------
   A slider, like the Comment/Browse switch on the review page — one control
   with a knob that moves, rather than a pair of buttons.

   32x16 rather than anything bigger because the same switch has to serve the
   collapsed rail: that is 68px wide, and the card inside it leaves about 36px
   between its padding. One size for both states beats a second set of numbers
   that only the rail ever uses.

   `m-0`, `border-0` and `p-0` are not spare — dashboard.css styles a bare
   `button` with the accent fill, its own padding and its own radius, and a
   utility only outranks that for a property it actually names. */
const ZONE_SWITCH =
  'relative m-0 inline-flex h-4 w-8 shrink-0 cursor-pointer items-center rounded-full border-0 p-0 ' +
  'transition-colors ' +
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-accent';

// The knob. `block` because a bare span is inline, and an inline box ignores
// the width it is given.
const ZONE_KNOB =
  'pointer-events-none block size-3 rounded-full bg-white shadow transition-transform';

export function AppShell({
  active,
  title,
  subtitle,
  actions,
  guide,
  fill,
  session: sessionProp,
  badges: badgesProp,
  activePanel = null,
  onPanel,
  children,
}: AppShellProps) {
  const controlled = sessionProp !== undefined;

  const [ownSession, setOwnSession] = useState<ShellSession | null>(null);
  const [ownBadges, setOwnBadges] = useState<ShellBadges>({});
  const session = controlled ? sessionProp : ownSession;
  const badges = badgesProp ?? ownBadges;

  const [collapsed, setCollapsed] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [mobile, setMobile] = useState(false);

  // Which clock the timestamps on the page below are read in. Lives in
  // lib/tz.ts rather than in state here, because the formatters that answer to
  // it are called from pages this component only wraps.
  const zone = useZone();
  // `right` is where the knob sits, not a claim that one zone is the true one —
  // see ZONE_LEFT/ZONE_RIGHT for why the ends are named by position.
  const right = zone === ZONE_RIGHT.id;
  const current = right ? ZONE_RIGHT : ZONE_LEFT;
  const other = right ? ZONE_LEFT : ZONE_RIGHT;

  // Fill in the sidebar on the pages that do not track a session of their own.
  //
  // Deliberately a bare fetch and not api(): that helper bounces to /login on a
  // 401, which is right for a page whose data has gone stale but wrong for a
  // decoration. The username and the two counts are the sidebar's own garnish —
  // failing to read them must leave the sidebar plain, never navigate away from
  // a live run. proxy.ts has already turned away anyone with no session at all.
  useEffect(() => {
    if (controlled) return;
    let cancelled = false;
    const getJson = async <T,>(url: string): Promise<T | null> => {
      try {
        const r = await fetch(url);
        return r.ok ? ((await r.json()) as T) : null;
      } catch {
        return null;
      }
    };
    (async () => {
      const status = await getJson<AuthStatus>('/api/auth/status');
      const user = status?.user;
      if (cancelled || !user) return;
      const hidden = status?.hiddenMenu ?? [];
      const permissions = status?.permissions ?? [];
      const isSuperAdmin = user.role === 'superadmin';
      setOwnSession({ username: user.username, isSuperAdmin, hidden, permissions });
      // The count badges an item this account may not have at all, and the
      // endpoint refuses the call in that case — and refuses everybody once the
      // area is switched off. Asking anyway would be a guaranteed 403 per page
      // load for a number with nowhere to appear.
      //
      // Feedback is grantable, so `permissions` is the question — and it already
      // reads as every area for an admin.
      //
      // A second badge counted the password-reset queue. That queue is gone:
      // people reset their own by email now.
      const wanted = (feature: string) =>
        !hidden.includes(feature) && (isSuperAdmin || permissions.includes(feature));
      const reviews = wanted('reviews')
        ? await getJson<{ count: number }>('/api/reviews-open-count')
        : null;
      if (cancelled) return;
      setOwnBadges({ reviews: reviews?.count });
    })();
    return () => {
      cancelled = true;
    };
  }, [controlled]);

  // Restore the collapsed rail. Read after mount, not during render, so the
  // server-rendered markup and the first client render agree.
  useEffect(() => {
    try {
      setCollapsed(localStorage.getItem(COLLAPSE_KEY) === '1');
    } catch {
      /* private mode — the rail just starts expanded */
    }
  }, []);

  const toggleCollapsed = () =>
    setCollapsed((c) => {
      try {
        localStorage.setItem(COLLAPSE_KEY, c ? '0' : '1');
      } catch {
        /* not worth failing the click over */
      }
      return !c;
    });

  // Below the breakpoint the sidebar is a drawer, so it must not also be a rail:
  // the two modes hide the labels in different ways and would fight.
  useEffect(() => {
    const mq = window.matchMedia(MOBILE_QUERY);
    const apply = () => setMobile(mq.matches);
    apply();
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, []);

  // Escape shuts the drawer, which is the only thing on screen that traps you.
  useEffect(() => {
    if (!drawerOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDrawerOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [drawerOpen]);

  const signOut = useCallback(async (e: React.MouseEvent) => {
    e.preventDefault();
    await sendJson('/api/auth/logout').catch(() => {}); // sign out regardless
    location.replace('/login');
  }, []);

  const rail = collapsed && !mobile;

  // What this viewer is allowed to see. A session that has not arrived yet reads
  // as a plain account with nothing switched off, so the sidebar fills in as the
  // reply lands instead of flashing the administration items and then dropping
  // them — which is the order the other way round would give.
  const access: NavAccess = {
    isSuperAdmin: !!session?.isSuperAdmin,
    hidden: session?.hidden ?? [],
    permissions: session?.permissions ?? [],
  };

  const badgeFor = (item: NavItem) => {
    if (item.badge === 'reviews') return badges.reviews || 0;
    return 0;
  };

  const itemClass = (on: boolean) =>
    cx(ITEM_BASE, on ? ITEM_ON : ITEM_IDLE, rail ? 'justify-center gap-0 px-0 py-2.5' : 'gap-3 px-3 py-2');

  // Draws an item that has already been judged visible — see visibleGroups() in
  // nav.ts, which is the one place that decides.
  function renderItem(item: NavItem) {
    const count = badgeFor(item);
    const body = (on: boolean) => (
      <>
        <Icon
          name={item.icon}
          className={cx(
            'size-[18px] shrink-0',
            on ? 'text-brand-accent' : 'text-neutral-400 group-hover:text-brand-accent'
          )}
        />
        <span className={rail ? 'hidden' : 'flex-1 truncate'}>{item.label}</span>
        {count ? (
          // Kept visible in the rail: the whole point of the count is that you
          // see it without opening anything, so it rides the icon's corner
          // rather than disappearing with the label.
          <span
            className={
              rail
                ? 'absolute top-0.5 right-1.5 rounded-full bg-rose-600 px-1 text-[9.5px] leading-[14px] font-bold text-white tabular-nums'
                : 'ml-auto min-w-5 shrink-0 rounded-full bg-rose-600 px-1.5 py-0.5 text-center text-[11px] font-bold text-white tabular-nums'
            }
            aria-label={count + ' waiting'}
          >
            {count}
          </span>
        ) : null}
      </>
    );
    // The tooltip carries the label as well as the hint, because in the rail the
    // label is the part that is no longer on screen.
    const tip = rail ? item.label + ' — ' + item.hint : item.hint;

    if (item.action === 'signout') {
      return (
        <li key={item.key}>
          {/* No `id="logout"` here, unlike the button on the account card:
              that one is the live path, and two elements answering to the same
              id is a bug waiting for whoever adds an action item to a group. */}
          <button type="button" className={itemClass(false)} title={tip} onClick={signOut}>
            {body(false)}
          </button>
        </li>
      );
    }

    // A dashboard panel. On the dashboard it toggles in place, as it always has;
    // from anywhere else it is a link that opens the dashboard with that panel
    // showing — which is new, and is what makes every panel reachable from
    // every page rather than only from the dashboard's own header.
    if (item.panel) {
      const on = !!onPanel && activePanel === item.panel;
      if (onPanel) {
        return (
          <li key={item.key}>
            <button
              type="button"
              className={itemClass(on)}
              aria-current={on ? 'page' : undefined}
              title={tip}
              onClick={() => onPanel(item.panel as PanelId)}
            >
              {body(on)}
            </button>
          </li>
        );
      }
      return (
        <li key={item.key}>
          <a className={itemClass(false)} href={'/dashboard?panel=' + item.panel} title={tip}>
            {body(false)}
          </a>
        </li>
      );
    }

    // A route. The sites table is the same destination as "close the open
    // panel", so on the dashboard this item does the latter without a reload.
    const here = active === item.key;
    const on = here && (!item.home || activePanel === null);
    if (here && item.home && onPanel) {
      return (
        <li key={item.key}>
          <button
            type="button"
            className={itemClass(on)}
            aria-current={on ? 'page' : undefined}
            title={tip}
            onClick={() => onPanel(null)}
          >
            {body(on)}
          </button>
        </li>
      );
    }
    return (
      <li key={item.key}>
        <a
          className={itemClass(on)}
          aria-current={on ? 'page' : undefined}
          href={item.href}
          title={tip}
        >
          {body(on)}
        </a>
      </li>
    );
  }

  const groupList = (items: NavItem[]) => {
    const rendered = items.map(renderItem).filter(Boolean);
    return rendered.length ? (
      <ul className="m-0 flex list-none flex-col gap-1 p-0">{rendered}</ul>
    ) : null;
  };

  /* ---------------- The account card ----------------
     Password and Sign out are icon buttons on the card at the foot of the
     sidebar rather than two more rows in the menu: they are about you, not
     about the sites. Each keeps the tooltip it had and gains an aria-label,
     because the label it used to carry as text is now the only thing a screen
     reader would have had to go on. */
  function accountButton(item: NavItem) {
    const icon = <Icon name={item.icon} className="size-3.5" />;
    const tip = item.label + ' — ' + item.hint;

    if (item.action === 'signout') {
      return (
        <button
          key={item.key}
          type="button"
          id="logout"
          className={cx(ACCOUNT_BTN, 'hover:text-rose-400')}
          title={tip}
          aria-label={item.label}
          onClick={signOut}
        >
          {icon}
        </button>
      );
    }
    if (item.panel) {
      const on = !!onPanel && activePanel === item.panel;
      if (onPanel) {
        return (
          <button
            key={item.key}
            type="button"
            className={cx(ACCOUNT_BTN, on ? 'bg-brand-accent/20 text-brand-accent' : 'hover:text-white')}
            aria-current={on ? 'page' : undefined}
            title={tip}
            aria-label={item.label}
            onClick={() => onPanel(item.panel as PanelId)}
          >
            {icon}
          </button>
        );
      }
      return (
        <a
          key={item.key}
          className={cx(ACCOUNT_BTN, 'hover:text-white')}
          href={'/dashboard?panel=' + item.panel}
          title={tip}
          aria-label={item.label}
        >
          {icon}
        </a>
      );
    }
    // A route (the Guide), lit while you are on it — the same treatment an
    // open panel gets above.
    const here = active === item.key;
    return (
      <a
        key={item.key}
        className={cx(ACCOUNT_BTN, here ? 'bg-brand-accent/20 text-brand-accent' : 'hover:text-white')}
        href={item.href}
        aria-current={here ? 'page' : undefined}
        title={tip}
        aria-label={item.label}
      >
        {icon}
      </a>
    );
  }

  return (
    <div
      className={cx(
        'shell flex min-h-dvh items-start max-nav:block',
        fill && 'shell-fill',
        rail && 'shell-rail',
        drawerOpen && 'shell-drawer-open'
      )}
    >
      {/* Only below the breakpoint, where the sidebar has slid off the side. */}
      <div className="shell-topbar sticky top-0 z-40 hidden h-14 items-center gap-3 border-b border-neutral-200 bg-white px-4 max-nav:flex">
        <button
          type="button"
          className="grid size-9 shrink-0 cursor-pointer place-items-center rounded-lg border border-neutral-200 bg-white p-0 text-neutral-600 transition-colors hover:border-lime-400 hover:text-lime-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-lime-700"
          aria-expanded={drawerOpen}
          aria-label={drawerOpen ? 'Close navigation' : 'Open navigation'}
          onClick={() => setDrawerOpen((o) => !o)}
        >
          <Icon name={drawerOpen ? 'close' : 'menu'} className="size-5" />
        </button>
        <span className="truncate text-[15px] font-bold text-neutral-900">{title}</span>
      </div>

      {/* Tapping outside the drawer closes it — presentational, so the button
          above stays the accessible control. `hidden` with `max-nav:block` and
          not the other way round: on a desktop this must not be a full-screen
          element sitting over the page at all, even a transparent one. */}
      <div
        className={cx(
          'shell-scrim fixed inset-0 z-50 hidden bg-neutral-900/55 transition-opacity max-nav:block motion-reduce:transition-none',
          drawerOpen ? 'opacity-100' : 'pointer-events-none opacity-0'
        )}
        onClick={() => setDrawerOpen(false)}
        aria-hidden="true"
      />

      <aside
        className={cx(
          'shell-nav z-30 flex shrink-0 flex-col border-r border-brand-border bg-brand-dark',
          // Sticky rather than fixed: the main column keeps the page's own
          // scrollbar, so nothing has to reimplement scrolling for the content.
          'sticky top-0 h-dvh transition-[width] duration-200 motion-reduce:transition-none',
          rail ? 'w-[68px]' : 'w-72',
          // Below the breakpoint it is a drawer laid over the page instead of a
          // column beside it: at this width the content needs the whole
          // viewport, and a persistent 68px strip would take a tenth of a
          // phone's width to show icons alone.
          'max-nav:fixed max-nav:top-0 max-nav:left-0 max-nav:z-[60] max-nav:h-dvh max-nav:w-[min(300px,86vw)] max-nav:shadow-[0_0_40px_rgba(0,0,0,.35)] max-nav:transition-transform',
          drawerOpen ? 'max-nav:translate-x-0' : 'max-nav:-translate-x-full'
        )}
        id="appnav"
      >
        <div
          className={cx(
            'flex shrink-0 items-center border-b border-brand-border',
            // The expanded row is taller than a normal header bar because the
            // brand is the animation now, and the animation is a lockup — mark,
            // name and strapline in one picture (see Brand.tsx for why it
            // cannot be cropped back to the mark). At the width this column
            // gives it that picture is ~111px tall; 128 leaves it a margin.
            // The rail keeps the old 64px: it shows the toggle alone.
            rail ? 'h-16' : 'h-32',
            // 52px of usable width cannot hold the mark, the name and the
            // toggle, and the toggle is the one thing you cannot do without —
            // collapsing is no use if there is nothing left to expand with. So
            // the rail's top row is the toggle alone. The mark is dropped
            // rather than shrunk: at this width it would be about 12px across,
            // which is not a logo, it is a smudge.
            rail ? 'justify-center px-3' : 'justify-between px-5'
          )}
        >
          {rail ? null : (
            <a
              className="flex min-w-0 flex-1 items-center rounded-lg no-underline focus-visible:outline-2 focus-visible:outline-offset-[3px] focus-visible:outline-brand-accent"
              href="/dashboard"
              title="Simul Digital — Automated QA"
            >
              {/* Shared with /login and /setup — see Brand.tsx. */}
              <Brand className="flex-1" />
            </a>
          )}
          {/* Two jobs, one slot. On a small screen the sidebar is a drawer laid
              over the topbar, so the toggle that opened it is unreachable and
              this becomes the way out; collapsing to a rail is a desktop idea
              and does nothing at that width anyway. */}
          <button
            type="button"
            className={cx(
              'grid shrink-0 cursor-pointer place-items-center rounded-lg border p-0 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-accent',
              rail
                ? 'size-9 border-brand-accent/40 bg-brand-accent/15 text-brand-accent hover:bg-brand-accent/25 hover:text-white'
                : 'size-7 border-transparent bg-transparent text-neutral-400 hover:bg-white/10 hover:text-white'
            )}
            onClick={mobile ? () => setDrawerOpen(false) : toggleCollapsed}
            aria-pressed={mobile ? undefined : collapsed}
            title={
              mobile ? 'Close navigation' : collapsed ? 'Expand the sidebar' : 'Collapse the sidebar'
            }
            aria-label={
              mobile ? 'Close navigation' : collapsed ? 'Expand the sidebar' : 'Collapse the sidebar'
            }
          >
            <Icon
              name={mobile ? 'close' : 'chevron'}
              className={cx('size-4', !rail && !mobile && 'rotate-180')}
            />
          </button>
        </div>

        <nav
          className={cx(
            'flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto py-5 text-sm',
            // The sidebar's own scrollbar colours — the default light one cuts
            // a bright stripe down a dark panel.
            '[scrollbar-color:rgba(255,255,255,.18)_transparent] [scrollbar-width:thin]',
            rail ? 'px-2' : 'px-3.5'
          )}
          aria-label="Main"
        >
          {/* Already filtered, and groups left with nothing in them are gone
              rather than standing as a heading over empty space — which is what
              a plain account gets for three of the four. */}
          {visibleGroups(access).map((group) => (
            <div key={group.title}>
              <h2
                className={
                  rail
                    ? 'sr-only'
                    : 'm-0 mb-2 px-2 text-[10px] font-bold tracking-wider text-neutral-400 uppercase'
                }
              >
                <span>{group.title}</span>
              </h2>
              {/* In the rail there is no room for the words, but the boundary
                  between groups still has to be legible — so the heading
                  becomes the rule it was sitting on. */}
              {rail ? <div className="mx-1.5 mb-2 h-px bg-brand-border" aria-hidden="true" /> : null}
              {groupList(group.items)}
            </div>
          ))}
        </nav>

        <div
          className={cx(
            'shrink-0 border-t border-brand-border bg-brand-surface/40',
            rail ? 'p-2' : 'p-3.5'
          )}
        >
          {/* Two rows now, not one. The zone switch did not fit on the identity
              line: beside the avatar it cost ~50px, and the line that gave them
              up was the role — "Super admin" arrived as "Super ad…", which is
              the one thing on this card that says what you may do. */}
          <div className="flex flex-col gap-2 rounded-xl border border-brand-accent/10 bg-brand-surface p-2">
            <div
              className={cx(
                'flex items-center',
                rail ? 'flex-col gap-2' : 'justify-between gap-2'
              )}
            >
              {session ? (
                <div
                  className={cx('flex min-w-0 items-center gap-3', !rail && 'flex-1')}
                  title={'Signed in as ' + session.username}
                >
                  <span className="relative shrink-0">
                    <span className="flex size-9 items-center justify-center rounded-lg bg-gradient-to-br from-brand-accent to-lime-500 text-sm font-bold text-brand-dark shadow">
                      {session.username.slice(0, 1).toUpperCase()}
                    </span>
                    <span
                      className="absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full bg-emerald-500 ring-2 ring-brand-dark"
                      aria-hidden="true"
                    />
                  </span>
                  <span className={rail ? 'hidden' : 'min-w-0 flex-1'}>
                    <b id="whoami" className="block truncate text-xs font-semibold text-white">
                      {session.username}
                    </b>
                    <small className="block truncate text-[11px] font-medium text-brand-accent">
                      {session.isSuperAdmin ? 'Super admin' : 'User'}
                    </small>
                  </span>
                </div>
              ) : null}
              <div className={cx('flex items-center gap-1', rail && 'flex-col')}>
                {visibleItems(ACCOUNT_ITEMS, access).map(accountButton)}
              </div>
            </div>

            {/* The label earns its place: a slider on its own says a thing is
                being switched but never which thing, and this is the only
                control in the sidebar that changes what the numbers on the
                page mean. It goes with the menu labels in the rail, where the
                tooltip carries it instead. */}
            <div
              className={cx(
                'flex items-center border-t border-brand-border pt-2',
                rail ? 'flex-col gap-1' : 'justify-between gap-2'
              )}
            >
              <span
                className={cx(
                  'text-[10px] font-semibold tracking-wide text-neutral-500 uppercase',
                  rail && 'hidden'
                )}
                aria-hidden="true"
              >
                Times shown in
              </span>
              {/* The knob's position is the state, and the label beside it names
                  that state in words — because a slider only means on and off,
                  and neither of these two zones is "off". Without the label,
                  knob-left would be a guess. */}
              <span className={cx('flex items-center', rail ? 'flex-col gap-1' : 'gap-2')}>
                <button
                  type="button"
                  className={cx(ZONE_SWITCH, right ? 'bg-brand-accent' : 'bg-neutral-600')}
                  // role="switch" to match the Comment/Browse slider on the
                  // review page, which is the app's other one of these.
                  role="switch"
                  aria-checked={right}
                  // Says what the switch does rather than where it is — the
                  // checked state already carries the where, and a name that
                  // changed with the state would be read out twice over.
                  aria-label={'Show dates and times in ' + ZONE_RIGHT.place + ' time'}
                  title={
                    'Times are shown in ' + current.place + ' time (' + current.id + '). ' +
                    'Click for ' + other.place + '.'
                  }
                  onClick={() => setZone(right ? ZONE_LEFT.id : ZONE_RIGHT.id)}
                >
                  <span
                    aria-hidden="true"
                    className={cx(ZONE_KNOB, right ? 'translate-x-[18px]' : 'translate-x-[2px]')}
                  />
                </button>
                <b className="text-[11px] leading-none font-bold text-brand-accent">
                  {current.label}
                </b>
              </span>
            </div>
          </div>
        </div>
      </aside>

      <main
        className={cx(
          'shell-main flex min-w-0 flex-1 flex-col',
          // A column, so /compare's full-height split can claim the leftover
          // space and every other page can simply stack header over content.
          fill ? 'nav:h-dvh nav:min-h-0 nav:overflow-hidden' : 'min-h-dvh',
          'max-nav:min-h-0'
        )}
      >
        {/* Sticky, unlike the header this replaces: the page below it scrolls
            for a dozen sites and the run controls it carries are the things you
            reach for while reading them. z-20 keeps it under the sidebar, which
            is the one thing that must stay on top. */}
        <header className="sticky top-0 z-20 flex min-h-16 shrink-0 flex-wrap items-center justify-between gap-4 border-b border-neutral-200 bg-white px-8 py-3 max-nav:px-5 max-[600px]:px-4">
          <div className="min-w-0">
            {/* The topbar already names the page — AppShell puts the same
                `title` in both — so below the breakpoint the heading stays in
                the document for the page to have one, and out of sight. */}
            <h1 className="m-0 truncate text-xl font-bold tracking-tight text-neutral-900 max-nav:sr-only">
              {title}
            </h1>
            {subtitle ? (
              <p className="m-0 mt-0.5 max-w-[82ch] text-xs text-neutral-500">{subtitle}</p>
            ) : null}
          </div>
          {actions || guide ? (
            <div className="flex flex-wrap items-center gap-3 max-[600px]:w-full">
              {actions}
              {guide ? <GuideLink section={guide} /> : null}
            </div>
          ) : null}
        </header>
        {/* Only the page content: the sidebar reads `access` directly, and this
            is for the controls buried inside a page that belong to a feature the
            menu can switch off. See access.tsx. */}
        <AccessProvider
          isSuperAdmin={access.isSuperAdmin}
          hidden={access.hidden}
          permissions={access.permissions}
        >
          {children}
        </AccessProvider>
      </main>
    </div>
  );
}
