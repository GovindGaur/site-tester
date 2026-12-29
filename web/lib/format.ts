// Small formatters the pages shared by copy-and-paste. Each one is reproduced
// exactly as it behaved, including where two pages disagreed.
//
// The absolute ones — fmtStamp, fmtStampShort, fmtDate, stampTitle — read the
// UK/India switch in lib/tz.ts rather than the browser's own clock. They take
// no extra argument on purpose: several of their callers are plain helpers
// rather than components, and giving every one of them a zone to thread through
// would have been a larger change than the switch is worth.
//
// The cost of that is a rule: a component that draws one of their results must
// call useZone(), or it will keep showing the old zone after the toggle.
//
// That rule used to name eight components, and a list of eight is a list the
// ninth gets left off. It is down to one, because every timestamp on these
// pages now goes through <Stamp> (components/Stamp.tsx) and Stamp subscribes
// itself — put one anywhere and it is already correct. SiteRow in
// DashboardPage.tsx is the exception, and only because it builds its Last run
// tooltip with fmtDate() in the row and hands it to Stamp as a string; the
// formatter runs outside the component that subscribes, so the row has to.
//
// Anything else calling these directly still owes a useZone(). The way not to
// owe one is to use Stamp.
//
// ---------------- Relative or absolute ----------------
//
// The signed-in pages say the date and put "3h ago" on the hover. They used to
// do the reverse. The tool is used to settle when something happened — which
// run, which comment, which sign-in — and "7d ago" cannot answer that.
//
// timeAgo did not go away: it is what stampTitle puts on the hover. And the
// guest review page still uses timeAgoReview on its face, deliberately. Whoever
// opens a share link has no account here and so no UK/India switch, so a date
// on that page would be right for one country and silently wrong for the other,
// where "2h ago" is true in both.

import { getZone, zoneLabel } from './tz';

/**
 * The dashboard's relative time: seconds up to a minute, then m/h/d.
 * `null`/missing reads as "never", which is what the Last run column wants.
 */
export function timeAgo(iso: string | null | undefined): string {
  if (!iso) return 'never';
  const s = Math.floor((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return s + 's ago';
  if (s < 3600) return Math.floor(s / 60) + 'm ago';
  if (s < 86400) return Math.floor(s / 3600) + 'h ago';
  return Math.floor(s / 86400) + 'd ago';
}

/**
 * The review page's relative time. Deliberately not the same function: it says
 * "just now" under a minute, and falls back to a date past 30 days, because a
 * comment thread reads as a conversation rather than a machine log.
 */
export function timeAgoReview(iso: string): string {
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  const mins = Math.round(ms / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return mins + 'm ago';
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return hrs + 'h ago';
  const days = Math.round(hrs / 24);
  return days < 30 ? days + 'd ago' : new Date(iso).toLocaleDateString();
}

/**
 * One date broken into fields in the chosen zone. `en-GB` fixes the digits and
 * the separators; nothing here is shown as Intl formatted it, so the locale
 * only has to be a predictable one rather than the right one.
 *
 * `hourCycle: 'h23'` and not `hour12: false` — the two are not synonyms. The
 * second one gives midnight as "24" under some ICU builds, which is a real
 * enough bug to have its own line in the spec.
 */
function partsIn(d: Date, timeZone: string): Record<string, string> {
  const out: Record<string, string> = {};
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(d);
  for (const p of parts) if (p.type !== 'literal') out[p.type] = p.value;
  return out;
}

/**
 * The long form, for tooltips and the Users panel's Created column:
 * "07/09/2026, 15:49:32 UK".
 *
 * The zone is named on the end because this is the one place a timestamp is
 * read closely — a tooltip you hovered to settle exactly when something
 * happened is no use if it does not say whose afternoon it means. The comma is
 * load-bearing: UsersPanel splits on it to show the date without the time.
 */
export const fmtDate = (iso: string | null | undefined): string => {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const p = partsIn(d, getZone());
  return `${p.day}/${p.month}/${p.year}, ${p.hour}:${p.minute}:${p.second} ${zoneLabel()}`;
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * The app's one way of saying when: "7 Sep 2026, 15:49", in the chosen zone.
 * Empty string for a missing or unparseable date, so each caller can say what
 * absent means in its own words — "never" in a column, nothing at all in a
 * sentence that would read badly with a word dropped into it.
 *
 * Written out rather than handed to toLocaleString, which formats to whatever
 * the browser is set to — and a column reading 9/7/2026 on one machine and
 * 07/09/2026 on the next is a list of dates nobody can scan. Even pinned to
 * en-GB it spells September "Sept", one character wider than every other month,
 * in a column that has no width to spare. 24h for the same reason: "3:05"
 * happens twice a day, and these are runs.
 *
 * So Intl supplies the numbers and MONTHS still supplies the name. No "UK"/"IN"
 * suffix, unlike fmtDate: this is read by scanning rather than by stopping, and
 * every row would carry the same three characters. stampTitle() names the zone
 * on the hover, and so does the switch that set it.
 */
export function fmtStamp(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = partsIn(d, getZone());
  // Number() to drop the leading zero partsIn pads to — "07 Sep" would be a
  // wider column for no gain.
  return `${Number(p.day)} ${MONTHS[Number(p.month) - 1]} ${p.year}, ${p.hour}:${p.minute}`;
}

/**
 * fmtStamp with the year left off: "7 Sep, 15:49".
 *
 * For the one place with no room for the full thing — the dashboard's "Test
 * runs" tile, whose note is a truncating 11px line about 134px wide on a 1280px
 * window. The full stamp measures 143px there, so the time came out as an
 * ellipsis: "Last run 8 Sep 2026, 03:…". A clipped clock is worse than no
 * clock, because it looks like a time until you try to read it.
 *
 * Day, month and time are identical to fmtStamp — only the year is implied, and
 * on a "last run" it is almost always this one. The tile carries stampTitle() on
 * its hover, which spells out the year, the seconds and the zone.
 */
export function fmtStampShort(iso: string | null | undefined): string {
  const full = fmtStamp(iso);
  // "7 Sep 2026, 15:49" → "7 Sep, 15:49". Built by removing from the one string
  // rather than re-formatting, so the two can never disagree about the date.
  return full.replace(/ \d{4},/, ',');
}

/**
 * What goes on the hover of a fmtStamp: "3h ago · 07/09/2026, 15:49:32 UK".
 *
 * The relative time first, because that is the thing the visible date stopped
 * saying — the screen now answers "when exactly", and the hover answers "how
 * long ago", which is the way round these two were before. The long form
 * follows it rather than replacing it: it carries the seconds and the zone
 * name, and both of those are why somebody hovers a timestamp at all.
 */
export const stampTitle = (iso: string | null | undefined): string =>
  iso ? timeAgo(iso) + ' · ' + fmtDate(iso) : '';

// fmtRunDate was here — fmtStamp(iso) || 'never', for the Last run column. That
// column is a <Stamp fallback="never"> now, and Stamp has to know the date is
// missing anyway to decide whether to draw the dotted hover hint. Two things
// answering "what does an empty date look like" is one too many.

/** Last path segment, or the hostname for a bare origin. Used in the perf panel. */
export function shortUrl(u: string): string {
  try {
    const x = new URL(u);
    return x.pathname.split('/').pop() || x.hostname;
  } catch {
    return u;
  }
}
