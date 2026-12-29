'use client';

// Which clock the absolute timestamps are read in — the team is split between
// the UK and India, and "15:49" means two different afternoons to them.
//
// Only two zones, deliberately. This is not a timezone picker: it is a switch
// between the two places the people using this tool actually sit, and a list of
// four hundred IANA names would make that a search box instead of one click.
//
// ---------------- What this does and does not reach ----------------
//
// Only the absolute times — fmtDate and fmtStamp in format.ts. The relative
// ones ("6d ago") are the same number in both countries, so there is nothing
// for a zone to change about them.
//
// It does not reach the scheduler. lib/runner.js fires a daily run when the
// *server's* getHours() matches schedule_hour, so the scheduled hour is a fact
// about the server's clock, not about whoever is looking at it. Re-stating it
// in a chosen zone would turn it into a promise the runner does not keep. The
// dashboard's "next run" preview is left reading the browser's own clock, which
// is what it did before this file existed.
//
// ---------------- Why a module store and not a context ----------------
//
// format.ts is called from ~8 places, several of them inside plain functions
// rather than components (whenWords, the row builders). Threading a context
// value to those would mean changing every call site and turning helpers into
// components. So the zone lives here, the formatters read it directly, and
// useZone() exists only to re-render the components that draw a formatted time.
// Those are named in the format.ts header.

import { useEffect, useSyncExternalStore } from 'react';

export type Zone = 'Europe/London' | 'Asia/Kolkata';

/** The switch in the sidebar's account card is built from this. */
export const ZONES: { id: Zone; label: string; place: string }[] = [
  { id: 'Europe/London', label: 'UK', place: 'United Kingdom' },
  { id: 'Asia/Kolkata', label: 'IN', place: 'India' },
];

/**
 * The two ends of that switch, named rather than indexed out of ZONES.
 *
 * A slider has a left and a right, and which zone sits at which end is a
 * decision — not something that should change silently because somebody
 * reordered the list above. LEFT is where the knob rests by default, which is
 * also the zone this app defaults to.
 */
export const ZONE_LEFT = ZONES[0];
export const ZONE_RIGHT = ZONES[1];

const KEY = 'st.timeZone';

// The server has no localStorage and no opinion, so it renders UK. The client's
// first render must agree with it — see start() for how the saved choice is
// applied a tick later rather than during render.
const DEFAULT: Zone = 'Europe/London';

let zone: Zone = DEFAULT;
let started = false;
const listeners = new Set<() => void>();

export const getZone = (): Zone => zone;

/** "UK" / "IN" — the short form the toggle and the tooltips both use. */
export const zoneLabel = (z: Zone = zone): string =>
  z === 'Asia/Kolkata' ? 'IN' : 'UK';

const isZone = (v: unknown): v is Zone =>
  v === 'Europe/London' || v === 'Asia/Kolkata';

/**
 * Where this machine thinks it is, narrowed to the two zones on offer. Anywhere
 * that is not India reads as UK — including Dubai and New York — because the
 * alternative is a third state this switch cannot show.
 */
function detect(): Zone {
  try {
    const name = Intl.DateTimeFormat().resolvedOptions().timeZone;
    // Both spellings are in the wild: the IANA name is Asia/Kolkata, and older
    // ICU data (and some Windows builds) still answer Asia/Calcutta.
    if (name === 'Asia/Kolkata' || name === 'Asia/Calcutta') return 'Asia/Kolkata';
    if (name) return DEFAULT;
  } catch {
    /* no Intl data — fall through to the offset */
  }
  // IST is UTC+05:30, which getTimezoneOffset reports as -330 (it counts the
  // minutes you must add to local time to reach UTC, so the sign is inverted).
  return new Date().getTimezoneOffset() === -330 ? 'Asia/Kolkata' : DEFAULT;
}

const emit = () => {
  for (const fn of listeners) fn();
};

export function setZone(next: Zone): void {
  if (next === zone) return;
  zone = next;
  try {
    localStorage.setItem(KEY, next);
  } catch {
    /* private mode — the choice holds for this page, just not the next one */
  }
  emit();
}

/**
 * Apply the stored choice, or this machine's own clock the first time. Run from
 * an effect rather than at module load: a value read during render could differ
 * from the server's markup, and React would throw out the tree it just
 * hydrated.
 */
function start(): void {
  if (started) return;
  started = true;
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(KEY);
  } catch {
    /* private mode */
  }
  const next = isZone(saved) ? saved : detect();
  if (next !== zone) {
    zone = next;
    emit();
  }
}

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};

/**
 * Read the zone, and re-render when it changes. Any component that draws a
 * formatter's result must call this even if it ignores the return value — they
 * read the module variable, so without a subscription the toggle would change
 * the store and leave the old string on screen. <Stamp> does it for you, and is
 * how every timestamp on the signed-in pages is drawn; this is for the rest.
 */
export function useZone(): Zone {
  const z = useSyncExternalStore(subscribe, getZone, () => DEFAULT);
  useEffect(start, []);
  return z;
}
