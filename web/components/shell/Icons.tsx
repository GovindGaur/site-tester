// The icon set the sidebar and page headers draw from.
//
// Inline SVG rather than emoji or a font: the emoji the nav used before rendered
// at a different size, weight and baseline on every OS, which is what made the
// old menu read as a list of unrelated links. These are one stroke weight, one
// grid and `currentColor`, so an item's icon and its label always agree — and
// they cost no dependency and no network request.

export type IconName =
  | 'grid'
  | 'compare'
  | 'chart'
  | 'beaker'
  | 'book'
  | 'message'
  | 'bell'
  | 'sheet'
  | 'users'
  | 'sliders'
  | 'gear'
  | 'inbox'
  | 'lock'
  | 'signout'
  | 'menu'
  | 'close'
  | 'chevron'
  | 'plus'
  | 'search'
  | 'sort'
  | 'filter'
  | 'tag'
  | 'user'
  | 'globe'
  | 'pulse'
  | 'chip'
  | 'calendar'
  | 'info'
  | 'help'
  | 'paperclip'
  | 'wide'
  | 'monitor'
  | 'tablet'
  | 'phone';

// Drawn on a 24×24 grid, stroked, no fills — see the note above.
// The widths a review can be looked at. Drawn as one family — same rounding,
// same stroke, differing only in proportion — so the switcher reads as one
// control and the shape alone says which is which. Wide against monitor is the
// one pair the eye has to tell apart on proportion alone, so the difference is
// made in both directions at once: wider *and* shorter, not merely wider.
const DEVICE_PATHS = {
  wide: (
    <>
      <rect x="1.5" y="5.5" width="21" height="10" rx="2" />
      <path d="M9 20h6M12 15.5V20" />
    </>
  ),
  monitor: (
    <>
      <rect x="2.5" y="4" width="19" height="12.5" rx="2" />
      <path d="M9 20h6M12 16.5V20" />
    </>
  ),
  tablet: (
    <>
      <rect x="5" y="2.5" width="14" height="19" rx="2.5" />
      <path d="M10.75 18.5h2.5" />
    </>
  ),
  phone: (
    <>
      <rect x="7.5" y="2.5" width="9" height="19" rx="2.5" />
      <path d="M11 18.75h2" />
    </>
  ),
};

const PATHS: Record<IconName, React.ReactNode> = {
  ...DEVICE_PATHS,
  grid: (
    <>
      <rect x="3" y="3" width="7.5" height="7.5" rx="1.5" />
      <rect x="13.5" y="3" width="7.5" height="7.5" rx="1.5" />
      <rect x="3" y="13.5" width="7.5" height="7.5" rx="1.5" />
      <rect x="13.5" y="13.5" width="7.5" height="7.5" rx="1.5" />
    </>
  ),
  compare: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M12 4v16" />
      <path d="M6.5 9h2.5M6.5 13h2.5M15 9h2.5M15 13h2.5" />
    </>
  ),
  // Two axes and a rising line: the trend charts, not a table of them. Its own
  // glyph rather than a borrowed one — `compare` is the split-pane icon, and
  // wearing it here would say "Figma" on a switch that means charts.
  chart: (
    <>
      <path d="M4 4v16h16" />
      <path d="m7.5 15 3.5-4.5 3 2.5 4-6" />
    </>
  ),
  beaker: (
    <>
      <path d="M9 3v6.5L4.8 17A2 2 0 0 0 6.5 20h11a2 2 0 0 0 1.7-3L15 9.5V3" />
      <path d="M8 3h8" />
      <path d="M6.2 14h11.6" />
    </>
  ),
  book: (
    <>
      <path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v14.5H6.5A2.5 2.5 0 0 0 4 20z" />
      <path d="M4 17.5V20h16" />
      <path d="M9 7h7" />
    </>
  ),
  message: (
    <>
      <path d="M20.5 12c0 4.1-3.8 7.4-8.5 7.4a10 10 0 0 1-2.5-.3L5 21l1.2-3.3A7 7 0 0 1 3.5 12C3.5 7.9 7.3 4.6 12 4.6s8.5 3.3 8.5 7.4Z" />
      <path d="M9 11h6M9 14h3.5" />
    </>
  ),
  bell: (
    <>
      <path d="M18 15.5V11a6 6 0 0 0-12 0v4.5L4.5 18h15z" />
      <path d="M9.5 18a2.5 2.5 0 0 0 5 0" />
    </>
  ),
  sheet: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M3 9.5h18M3 15h18M9 9.5V20M15 9.5V20" />
    </>
  ),
  users: (
    <>
      <circle cx="9.5" cy="8" r="3.5" />
      <path d="M3.5 20c0-3.3 2.7-5.5 6-5.5s6 2.2 6 5.5" />
      <path d="M16.5 5.2a3.5 3.5 0 0 1 0 6.6" />
      <path d="M18 14.9c1.6.8 2.6 2.3 2.6 4.1" />
    </>
  ),
  // Three switches at different settings — the panel is a column of on/off
  // controls, and a single toggle would have read as one setting rather than the
  // shape of the whole page.
  sliders: (
    <>
      <path d="M4 7h10M18 7h2" />
      <path d="M4 12h4M12 12h8" />
      <path d="M4 17h8M16 17h4" />
      <circle cx="16" cy="7" r="2" />
      <circle cx="10" cy="12" r="2" />
      <circle cx="14" cy="17" r="2" />
    </>
  ),
  // Settings. A gear rather than another set of sliders: `sliders` is Menu &
  // access, which is a row of switches and looks like one — this is the panel
  // where values are typed in, and the two should not read as the same item.
  //
  // A closed toothed outline rather than radial ticks around a circle. The
  // ticks were the first attempt and they read as a *sun* at 18px in the rail,
  // which is what the screenshot showed.
  gear: (
    <>
      <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
      <circle cx="12" cy="12" r="3" />
    </>
  ),
  inbox: (
    <>
      <path d="M3.5 13.5 6 5h12l2.5 8.5V19a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 19z" />
      <path d="M3.5 13.5H9l1 2.5h4l1-2.5h5.5" />
    </>
  ),
  lock: (
    <>
      <rect x="4.5" y="10.5" width="15" height="10" rx="2" />
      <path d="M8 10.5V7.5a4 4 0 0 1 8 0v3" />
      <path d="M12 14.5v2.5" />
    </>
  ),
  signout: (
    <>
      <path d="M14.5 4.5H6.5A1.5 1.5 0 0 0 5 6v12a1.5 1.5 0 0 0 1.5 1.5h8" />
      <path d="M16 8.5 19.5 12 16 15.5" />
      <path d="M10 12h9.5" />
    </>
  ),
  menu: <path d="M4 7h16M4 12h16M4 17h16" />,
  close: <path d="m6 6 12 12M18 6 6 18" />,
  chevron: <path d="m9.5 6 6 6-6 6" />,
  // Attach an image to a review comment. Drawn rather than set as the 📎
  // emoji, which was the first attempt: at this size an emoji is a glyph the
  // font decides, it does not take `currentColor`, and it came out as an
  // unreadable smudge beside controls that are all clean 1.7px strokes.
  paperclip: (
    <path d="M17.5 9.5 10 17a3.5 3.5 0 0 1-5-5l7.5-7.5a2.5 2.5 0 0 1 3.5 3.5L8.5 15.5a1.5 1.5 0 0 1-2-2L13 7" />
  ),
  // The five below label a card rather than a menu item: the tinted tile in a
  // panel's header band, and the four summary cards above the dashboard. See
  // Panel() and Kpis() in DashboardPage.tsx.
  plus: <path d="M12 5v14M5 12h14" />,
  // The four that label the comment list's own controls — see CommentSidebar.
  // Drawn here rather than inline there for the reason at the top of this file:
  // one stroke weight and one grid, so they sit level with the words beside
  // them instead of each finding its own baseline.
  search: (
    <>
      <circle cx="11" cy="11" r="6.5" />
      <path d="m15.8 15.8 4.2 4.2" />
    </>
  ),
  // Two arrows, up and down. The stems are unequal on purpose: equal ones read
  // as a single double-headed arrow rather than as a choice of direction.
  sort: <path d="M7.5 20V5m0 0L4 8.5M7.5 5 11 8.5M16.5 4v15m0 0 3.5-3.5M16.5 19 13 15.5" />,
  filter: <path d="M3.5 5.5h17l-6.5 7.5V20l-4-2.5v-5z" />,
  tag: (
    <>
      <path d="M3.5 11.2V4.5a1 1 0 0 1 1-1h6.7a1 1 0 0 1 .7.3l8.3 8.3a1 1 0 0 1 0 1.4l-6.7 6.7a1 1 0 0 1-1.4 0L3.8 11.9a1 1 0 0 1-.3-.7" />
      <circle cx="7.75" cy="7.75" r="1.25" />
    </>
  ),
  // One person, for the assignee control. `users` beside it is the crowd — the
  // Users panel — and the two are never both in view, so the difference only
  // has to hold against its own label.
  user: (
    <>
      <circle cx="12" cy="8" r="3.75" />
      <path d="M4.5 20.5a7.5 7.5 0 0 1 15 0" />
    </>
  ),
  globe: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M3.5 12h17" />
      {/* The meridian, as an ellipse flattened to a curve pair — a plain
          vertical line reads as a crosshair rather than as a globe. */}
      <path d="M12 3.5c2.4 2.3 3.6 5.1 3.6 8.5S14.4 18.2 12 20.5c-2.4-2.3-3.6-5.1-3.6-8.5S9.6 5.8 12 3.5" />
    </>
  ),
  pulse: <path d="M3 12h3.5l2-5 3.5 10 2.5-5h6.5" />,
  chip: (
    <>
      <rect x="6.5" y="6.5" width="11" height="11" rx="2" />
      <path d="M10 3.5v3M14 3.5v3M10 17.5v3M14 17.5v3" />
      <path d="M3.5 10h3M3.5 14h3M17.5 10h3M17.5 14h3" />
    </>
  ),
  calendar: (
    <>
      <rect x="3.5" y="5.5" width="17" height="15" rx="2.5" />
      <path d="M3.5 10.5h17M8 3.5v4M16 3.5v4" />
    </>
  ),
  // Marks a column heading whose cells have more on the hover — see <Stamp> in
  // components/Stamp.tsx. Drawn as the lowercase form rather than a serif "i":
  // at the 13px these headings run, a stem with a separate dot above it is the
  // only version that still reads as an "i" and not as an exclamation mark.
  // The dot is a zero-length stroke, which `stroke-linecap: round` paints as a
  // circle — a real <circle r="1"> at this weight comes out as a ring.
  info: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 11.5v5M12 7.75v.01" />
    </>
  ),
  help: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M9.75 9.5a2.25 2.25 0 1 1 3.2 2.04c-.6.28-.95.86-.95 1.52v.44M12 16.5v.01" />
    </>
  ),
};

/**
 * One icon, sized in `em` so it tracks whatever text it sits beside.
 * `aria-hidden` throughout: every icon in this app is paired with a real label,
 * so announcing it again would only add noise for a screen reader.
 */
export function Icon({ name, className }: { name: IconName; className?: string }) {
  return (
    <svg
      className={className ? 'icon ' + className : 'icon'}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {PATHS[name]}
    </svg>
  );
}
