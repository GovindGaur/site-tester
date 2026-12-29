// The navigation model — one list, read by every page.
//
// The old menu was a flat row of eleven links repeated (differently) in three
// page headers: routes and dashboard panels side by side in whatever order they
// were added, so "Users" sat next to "Compare with Figma" and you had to read
// all eleven to find either. Nothing was dropped in the regroup; the same
// destinations are grouped by what they are *for*, which is what lets the
// sidebar show a heading above each group instead of one undifferentiated list.
//
// Two have been renamed since: Dashboard is Automated QA and Compare with Figma
// is Manual QA — the two halves of one job, which the old names hid. Labels
// only; see the note above the Testing group for why the keys did not move.
//
// An item is one of three things:
//   - `href`    a real route (/dashboard, /compare)
//   - `panel`   one of the dashboard's account panels, which are in-page state
//   - `action`  sign out, which is a request rather than a destination
//
// A panel item is a button on the dashboard (it toggles the panel, as it always
// did) and a link to /dashboard?panel=<id> anywhere else — so every panel is now
// reachable from every page instead of only from the dashboard's own header.

import type { IconName } from './Icons';

export type PanelId =
  | 'usersPanel'
  | 'menuPanel'
  | 'settingsPanel'
  | 'pwPanel'
  | 'allTestsPanel'
  | 'libPanel'
  | 'gsPanel'
  | 'notifyPanel'
  | 'reviewPanel';

export interface NavItem {
  /** Stable id. `AppShell active=` names one of these to mark the current page. */
  key: string;
  label: string;
  icon: IconName;
  /** Shown under the page title, and as the item's tooltip when collapsed. */
  hint: string;
  href?: string;
  panel?: PanelId;
  action?: 'signout';
  /** The sites table — reached by the same item that resets an open panel. */
  home?: boolean;
  /**
   * Switchable, but not a place you can go. Trends is a button on a site row —
   * it has no route and no panel, so there is nothing for the sidebar to link
   * to — yet a super admin should still be able to switch it off, and that
   * switch is built from this list (see MenuPanel, which reads NAV_GROUPS
   * directly rather than the filtered view).
   *
   * So the item exists here for its key, label, hint and icon, and
   * visibleItems() drops it. The control it governs asks useAccess().can()
   * where it stands, like the others buried inside a page.
   */
  unlisted?: boolean;
  /**
   * Only a super admin sees it, and no grant can change that. The three
   * administration areas: who may sign in, what is switched on, and the reset
   * queue. They decide who may do anything at all, so handing one out per
   * account would make the role mean nothing. `requireSuperAdmin` in server.js
   * refuses the endpoints too — this flag decides what is *shown*, never what
   * is allowed.
   */
  superAdmin?: boolean;
  /**
   * Can be given to a plain account, one person at a time, from the Users
   * panel. The key doubles as the grant key in lib/features.js GRANTABLE, which
   * is where the endpoints it unlocks are listed.
   *
   * An account without the grant does not see the item; a super admin sees all
   * of them. Untouched by either flag — Dashboard, Password, Sign out — is
   * everybody's.
   */
  grantable?: boolean;
  /**
   * Can be switched off for everyone from Administration → Menu & access. The
   * key doubles as the feature key in lib/features.js, which is where the
   * endpoints that go off with it are listed — so a `hideable` item here needs
   * an entry there, or the switch would hide the menu item and leave the API
   * wide open. Dashboard, Users and Menu & access are deliberately not
   * hideable: they are the way back in.
   */
  hideable?: boolean;
  /** Which live count to show on the right of the item, if any. */
  badge?: 'reviews';
}

export interface NavGroup {
  title: string;
  items: NavItem[];
}

export const NAV_GROUPS: NavGroup[] = [
  {
    title: 'Testing',
    items: [
      // The two labels name what each one *is*, rather than where it goes or
      // what it reads. "Dashboard" described a layout, not a job, and "Compare
      // with Figma" named the input — so the pair read as unrelated tools when
      // they are the two halves of the same job. The keys, routes and grant
      // names are untouched: `dashboard`/`/dashboard` and `compare`/`/compare`
      // are in saved links, in lib/features.js GRANTABLE and in every account's
      // stored permissions, and renaming a key would silently revoke a grant.
      {
        key: 'dashboard',
        label: 'Automated QA',
        icon: 'grid',
        href: '/dashboard',
        home: true,
        hint: 'Every site you look after. Run QA on demand or on a schedule.',
      },
      {
        key: 'compare',
        label: 'Manual QA',
        icon: 'compare',
        href: '/compare',
        grantable: true,
        hideable: true,
        hint: 'A Figma design beside the built page, with a QA run and a pixel diff.',
      },
      {
        key: 'trends',
        label: 'Trends',
        icon: 'chart',
        // No href and no panel: this is the Trends button on a site row. Here
        // only so it can be switched off and handed out — see `unlisted`.
        unlisted: true,
        grantable: true,
        hideable: true,
        hint: 'Per-version charts for one site — issues, load time, new against fixed.',
      },
    ],
  },
  {
    title: 'Test cases',
    items: [
      {
        key: 'allTests',
        label: 'All test cases',
        icon: 'beaker',
        panel: 'allTestsPanel',
        grantable: true,
        hideable: true,
        hint: 'Every check this tool performs — the built-in suite and your own additions.',
      },
      {
        key: 'library',
        label: 'Test library',
        icon: 'book',
        panel: 'libPanel',
        grantable: true,
        hideable: true,
        // Says both halves on purpose. This hint is the description under the
        // switch in Menu & access, and the switch also takes the Tests button
        // off every site row — a hint that named only the templates would
        // under-state what turning it off does.
        hint: 'Reusable test-case templates, plus each site’s own test cases from its row.',
      },
    ],
  },
  {
    title: 'Results & sharing',
    items: [
      {
        key: 'reviews',
        label: 'Visual feedback',
        icon: 'message',
        panel: 'reviewPanel',
        grantable: true,
        hideable: true,
        badge: 'reviews',
        // "Reviews" read as product reviews on a tool aimed at shops, and the
        // word was already doing two other jobs here — the QA verdict, and the
        // Comments button on each row. The panel id, the route and /api/reviews*
        // keep the old name on purpose: the share links are already out with
        // clients, and the token in one is the whole credential.
        hint: 'Share a page with a client and collect their comments on it.',
      },
      {
        key: 'alerts',
        label: 'Alerts',
        icon: 'bell',
        panel: 'notifyPanel',
        grantable: true,
        hideable: true,
        hint: 'Where a run’s findings are sent — Slack, Teams or any webhook.',
      },
      {
        key: 'sheets',
        label: 'Google Sheets',
        icon: 'sheet',
        panel: 'gsPanel',
        grantable: true,
        hideable: true,
        hint: 'Write each run’s results out to a Google Sheet automatically.',
      },
    ],
  },
  {
    title: 'Administration',
    items: [
      {
        key: 'users',
        label: 'Users',
        icon: 'users',
        panel: 'usersPanel',
        superAdmin: true,
        hint: 'Who can sign in, what they may do, and their sign-in history.',
      },
      {
        key: 'menu',
        label: 'Menu & access',
        icon: 'sliders',
        panel: 'menuPanel',
        superAdmin: true,
        hint: 'Switch parts of the app off for everyone, without removing them.',
      },
      {
        key: 'settings',
        label: 'Settings',
        icon: 'gear',
        panel: 'settingsPanel',
        superAdmin: true,
        // Deliberately neither `hideable` nor `grantable`, like Users and
        // Menu & access — this is where the mail server that sends password
        // reset links is configured, so it is part of the way back in. Hiding
        // it, or handing it to a plain account, are both ways to end up locked
        // out or to let somebody redirect everybody's reset email. The Figma
        // token sits here for the related reason: it is one credential for the
        // whole install, not a per-run input.
        hint: 'The mail server that sends password reset links, the Figma token Manual QA reads designs with, and the ClickUp connection.',
      },
    ],
  },
];

// A "Reset requests" item sat here. It opened the queue of people waiting on a
// super admin to set them a new password, and carried a pending-count badge.
// People reset their own by email now — see /api/auth/forgot — so there is no
// queue, and `POST /api/users/:id/password` in the Users panel is what remains
// for the case where mail cannot reach somebody.

/** Pinned to the bottom of the sidebar: about you, not about the sites. */
export const ACCOUNT_ITEMS: NavItem[] = [
  {
    // Here rather than in NAV_GROUPS so it stays out of Menu & access, which
    // builds a switch for every item in those groups. The guide is how people
    // learn the rest of the menu; switching it off would help nobody.
    key: 'guide',
    label: 'Guide',
    icon: 'help',
    href: '/guide',
    hint: 'How to work each part of this tool, step by step.',
  },
  {
    key: 'password',
    label: 'Password',
    icon: 'lock',
    panel: 'pwPanel',
    hint: 'Change your own password. Signs out your other devices.',
  },
  {
    key: 'signout',
    label: 'Sign out',
    icon: 'signout',
    action: 'signout',
    hint: 'End this session on this device.',
  },
];

const ALL_ITEMS: NavItem[] = [...NAV_GROUPS.flatMap((g) => g.items), ...ACCOUNT_ITEMS];

const PANEL_IDS = new Set<string>(
  ALL_ITEMS.filter((i) => i.panel).map((i) => i.panel as string)
);

/** The item that opens a panel, so a page header can borrow its label and hint. */
export const itemForPanel = (id: PanelId): NavItem | undefined =>
  ALL_ITEMS.find((i) => i.panel === id);

/**
 * Validate a `?panel=` value before trusting it as state. Anything unrecognised
 * is treated as absent, so a stale or hand-edited link lands on the sites table
 * rather than on a blank page.
 */
export const asPanelId = (value: string | null): PanelId | null =>
  value && PANEL_IDS.has(value) ? (value as PanelId) : null;

/* ---------------- Who sees what ----------------
 *
 * Three independent reasons an item may not be on screen, asked in this order
 * because they answer to different people:
 *
 *   - it is switched off install-wide, which a super admin decided and which
 *     applies to that super admin too — "we don't use this" rather than "you
 *     may not". This one wins: a grant cannot reopen a switched-off area, which
 *     is why it is checked first.
 *   - it is one of the three administration areas, and you are not a super admin
 *   - it is grantable, and this account was not given it
 *
 * None of the three is a security boundary. The API refuses the same requests on
 * its own — requireSuperAdmin for the administration areas, and two middlewares
 * built from lib/features.js for the rest — so the worst a stale menu can do is
 * offer a click that comes back 403.
 */

export interface NavAccess {
  isSuperAdmin: boolean;
  /** Feature keys switched off for everyone — `hiddenMenu` from /api/auth/status. */
  hidden: string[];
  /**
   * Grant keys this account holds — `permissions` from /api/auth/status, which
   * already reads as every grantable area for a super admin. Optional so a
   * caller that predates grants still compiles; an absent list grants nothing,
   * which is the safe way round.
   */
  permissions?: string[];
}

export const isItemVisible = (item: NavItem, access: NavAccess): boolean => {
  if (item.hideable && access.hidden.includes(item.key)) return false;
  if (access.isSuperAdmin) return true;
  if (item.superAdmin) return false;
  return !item.grantable || (access.permissions ?? []).includes(item.key);
};

/**
 * The items to draw. `unlisted` ones are dropped whatever the access says:
 * they have no destination, so a sidebar row for one would be a link to
 * nowhere. They are still in NAV_GROUPS, which is what puts them in Menu &
 * access — the switch is the whole reason they are listed at all.
 */
export const visibleItems = (items: NavItem[], access: NavAccess): NavItem[] =>
  items.filter((item) => !item.unlisted && isItemVisible(item, access));

/**
 * The groups to draw. Emptied groups are dropped rather than left as a heading
 * with nothing under it — which is what a plain account gets for three of the
 * four, and what everybody gets for a group whose every item is switched off.
 */
export const visibleGroups = (access: NavAccess): NavGroup[] =>
  NAV_GROUPS.map((group) => ({ ...group, items: visibleItems(group.items, access) })).filter(
    (group) => group.items.length > 0
  );

/**
 * May this panel be opened at all? Asked of a `?panel=` in the URL, which is
 * the one way to name a panel without clicking the item that opens it.
 */
export const panelAllowed = (id: PanelId, access: NavAccess): boolean => {
  const item = itemForPanel(id);
  return !!item && isItemVisible(item, access);
};
