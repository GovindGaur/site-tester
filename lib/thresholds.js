// Numbers that decide whether a measurement becomes a finding.
//
// This file exists because the slow-page threshold did not. It was the literal
// `3000` written out twelve times across five modules — the issue that gets
// raised, the count in the run summary, the screenshot decision, the "why is
// this slow" note, the evidence step's wording, two spreadsheet labels, the
// Excel amber fill, the Slow Pages sheet, and the Google Sheet's equivalent.
// Changing the threshold meant finding all twelve, and missing one meant the
// summary at the top of a client's spreadsheet disagreed with the issue list
// underneath it — a discrepancy nothing would have flagged, because each half
// was internally consistent.
//
// The labels are derived here too, for the same reason: "Slow pages (>3s)" was
// written by hand beside a `> 3000`, so the two could drift apart and the
// column heading would quietly start lying about the column.
//
// A trap worth naming, because it is what a find-and-replace would have hit:
// lib/evidence.js carries two more `3000`s that are *kilobytes*, not
// milliseconds — `perf.totalKB > 3000` is the heavy-page note. They are a
// different measurement that happens to share a number, and they stay where
// they are.

/**
 * A page slower than this is reported as a "Slow load" finding.
 *
 * Strictly greater than, matching the label: at exactly this many milliseconds
 * a page is not yet slow. Every comparison in the codebase reads this constant,
 * so the operator is the one thing still repeated — keep it `>`.
 */
export const SLOW_PAGE_MS = 4000;

/** A time to first byte above this is called out as a slow server response. */
export const SLOW_TTFB_MS = 1000;

/**
 * How the threshold is written in a heading a client reads — "(>4s)".
 *
 * Seconds rather than milliseconds because it sits in a summary next to round
 * numbers, and `4.5` rather than `4.5000` because a threshold that is not a
 * whole number of seconds should still read as one value rather than as a
 * float with a tail.
 */
export const slowPageLabel = () => `>${Number((SLOW_PAGE_MS / 1000).toFixed(2))}s`;

// Google's own "good" / "poor" boundaries. Anything past POOR is what gets
// raised as an issue; between the two is reported but not flagged.
export const VITALS_THRESHOLDS = {
  lcp: { good: 2500, poor: 4000 },
  cls: { good: 0.1, poor: 0.25 },
  inp: { good: 200, poor: 500 },
};
