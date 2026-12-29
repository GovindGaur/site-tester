'use client';

// Every timestamp the signed-in pages draw.
//
// ---------------- Why this is a component ----------------
//
// The same two lines were copied into nine places:
//
//   <span title={stampTitle(iso)}>{fmtStamp(iso)}</span>
//
// which is fine until the pair has to gain something — and it just did. The
// hover was invisible: a date that reveals the seconds and the zone looked
// exactly like a date that does not, so nobody hovered one and the long form
// may as well not have existed. The fix is a mark on the text, and a mark that
// has to be added to nine call sites by hand is a mark that will be missing
// from the tenth.
//
// So: one component that owns the date, the hover and the affordance together,
// and no call site that can have two of the three.
//
// ---------------- Why a dotted underline ----------------
//
// It is the oldest "there is more here" signal on the web — what `<abbr>` has
// meant since browsers had chrome to speak of — and it reads as an invitation
// rather than as a link, which a solid underline would. It also costs nothing
// horizontally, which matters: these sit in a Created column already narrow
// enough that fmtStamp drops the leading zero off the day to save a few pixels.
// An icon beside each date would have cost that column another ~16px on every
// row to say the same thing three times over.
//
// The icon still exists, once, at the top of the column — see <StampHint>.
//
// ---------------- Why it calls useZone() itself ----------------
//
// format.ts's header names eight components that must call useZone() because
// they draw a formatted time, on pain of the UK/India toggle leaving a stale
// string on screen. That list is a rule enforced by a comment, which is the
// kind of rule a tenth call site breaks. Subscribing here means the component
// that renders the string is always subscribed, whoever renders it. The
// existing calls upstairs stay — those rows draw fmtRunDate and whenWords too,
// which are not this component's business.

import { fmtDate, fmtStamp, fmtStampShort, stampTitle } from '@/lib/format';
import { useZone } from '@/lib/tz';
import { Icon } from '@/components/shell/Icons';

/**
 * The three ways a date is written here, each paired with what its hover adds.
 *
 * Keeping the pairs together is the point: a face and a hover that say the same
 * thing make the hover pointless, and "different how" is a decision per column
 * rather than a global one.
 *
 *  full  — "16 Sep 2026, 10:41"; hover adds "2d ago", the seconds and the zone
 *  short — the same without the year, for the Test runs tile and its ~134px
 *  day   — "09/09/2026"; hover adds the time. The Users panel's Created column,
 *          which is scanned for the day an account was opened and nothing more.
 */
const FORMS = {
  full: { face: fmtStamp, hover: stampTitle },
  short: { face: fmtStampShort, hover: stampTitle },
  // The comma in fmtDate is load-bearing, and this is the split its note means.
  day: { face: (iso: string) => fmtDate(iso).split(',')[0], hover: fmtDate },
} as const;

export function Stamp({
  iso,
  form = 'full',
  hover,
  fallback,
  className,
  style,
}: {
  iso: string | null | undefined;
  form?: keyof typeof FORMS;
  /**
   * Replaces the hover the form would have produced. One column wants it: the
   * sites table's Last run, whose tooltip is the plain fmtDate rather than the
   * full form's own hover.
   */
  hover?: string;
  /** What to draw when there is no date: "never" in a column, nothing in a sentence. */
  fallback?: string;
  className?: string;
  /** Layout the old inline span carried — margins, white-space — not colour. */
  style?: React.CSSProperties;
}) {
  useZone();

  // Asked of `iso` rather than of the result: fmtDate answers "—" where the
  // other two answer "", so a falsy check would let one missing date through
  // wearing a dotted underline and a tooltip reading "— · —".
  const text = iso ? FORMS[form].face(iso) : '';

  // No date, nothing to reveal. Drawn as plain text: a dotted underline on
  // "never" would promise a hover that has nothing behind it, which is a worse
  // lie than no hint at all. It still takes the className and style so the cell
  // it sits in does not change shape depending on whether the date is there.
  if (!text)
    return fallback ? (
      <span className={className} style={style}>
        {fallback}
      </span>
    ) : null;

  return (
    <span
      className={className ? 'stamp ' + className : 'stamp'}
      style={style}
      title={hover ?? FORMS[form].hover(iso)}
    >
      {text}
    </span>
  );
}

/**
 * The ⓘ that goes in a column heading whose dates are <Stamp>s.
 *
 * One per column rather than one per row. The underline says "hover me" to
 * somebody who already knows the convention; this says what they get, once, to
 * somebody who does not — and a heading is where you look when you are asking
 * what a column is, which is the same moment.
 *
 * Only headings whose column is *entirely* dates carry it. The Comments column
 * on Visual feedback has a date on its last line and counts above it, and an ⓘ
 * there would be read as explaining the counts.
 */
export function StampHint() {
  return (
    // The title sits on a wrapper rather than on the <svg>: every Icon is
    // aria-hidden, deliberately — see Icons.tsx — and hanging an accessible
    // name on something hidden from the accessibility tree is a contradiction
    // the browser resolves by dropping it. role="img" + aria-label gives this
    // one an announced name without making every other icon reconsider its own.
    //
    // It is also on the icon rather than the whole <th>: the heading word is
    // not the thing being explained, and a tooltip that opened whenever the
    // pointer crossed "Created" on its way into the column would never stop.
    <span
      className="stamp-hint"
      role="img"
      aria-label="Hover any date for the exact time, seconds and time zone"
      title="Hover any date for the exact time, seconds and time zone"
    >
      <Icon name="info" />
    </span>
  );
}
