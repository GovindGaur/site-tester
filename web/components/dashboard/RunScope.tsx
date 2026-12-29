'use client';

// The Mode menu — the one control deciding how much of a site a run covers.
//
// The extra check categories used to be a full-width strip of tick boxes under
// the form, and then briefly a second group inside this menu. They are neither
// now: the mode carries them, and each mode names what it brings.
//
// The mode is the *only* control over the checks, here and afterwards: the
// chips that used to sit in the site table's Checks column are gone too, and
// ModeCell rewrites the flags when the mode changes on a row. So there is one
// derivation — checksForMode() in SiteCells — and nowhere for the two to drift.
// The API still takes the five flags individually, for scripts and CI.
//
// "Broken links only" was an item here and went: it reported nothing a full
// crawl misses, and moving a site in or out of it made a run's fixed/new counts
// lie. "SEO Testing" is also a subset and is offered anyway, because the second
// half of that sentence is no longer true of any mode — a run records what it
// examined and diffIssues() will not call a category fixed or regressed unless
// both runs looked at it. See SITE_MODES in lib/tester.js for both stories.
//
// The items are checkboxes, as asked, and one-at-a-time under the hood — `mode`
// is a single column and the engine threads `crawls` through the run — so
// ticking another swaps rather than adds, and the group heading says so rather
// than leaving the reader to notice.

import { useEffect, useId, useRef, useState } from 'react';
import { cx } from '@/lib/cx';
import { Icon } from '@/components/shell/Icons';
import {
  checksForMode,
  checksIncluded,
  MODE_LABELS,
  MODE_SUBLINES,
  modeRunsTests,
  MODE_TITLES,
  type Checks,
} from './SiteCells';

type Props = {
  mode: string;
  onChange: (next: { mode: string; checks: Checks }) => void;
  /** Names the trigger for assistive tech, whose text is only the mode. */
  label?: string;
};

export default function RunScope({ mode, onChange, label = 'Mode' }: Props) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menuId = useId();

  // Close on a click anywhere else, and on Escape. Escape also returns focus to
  // the button, so keyboard use does not get dropped back at the top of the page.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const pickMode = (next: string) => {
    if (next === mode) return;
    onChange({ mode: next, checks: checksForMode(next) });
  };

  const current = MODE_LABELS[mode] || MODE_LABELS.full;

  return (
    <div className="runscope" ref={wrap}>
      <button
        type="button"
        className="runscope-trigger"
        ref={trigger}
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-haspopup="true"
        aria-controls={menuId}
        aria-label={`${label}: ${current}`}
      >
        <span className="runscope-summary">{current}</span>
        {/* The app's own chevron rather than the ▾ character this used to
            print. In the previous body face that glyph read as an arrow; in
            Inter it renders as a short dash, so a control that opens a menu
            looked like a control with a stray hyphen in it. The rotated SVG
            also matches the arrow the two real <select>s beside it draw, and
            turns to face up while the menu is open. */}
        <Icon
          name="chevron"
          className={cx(
            'size-3.5 shrink-0 text-neutral-400 transition-transform',
            open ? '-rotate-90' : 'rotate-90'
          )}
        />
      </button>

      {open ? (
        <div className="runscope-menu" id={menuId} role="group" aria-label={label}>
          <p className="runscope-group">Coverage — one at a time</p>
          {Object.keys(MODE_LABELS).map((m) => (
            <label className="runscope-item" key={m} title={MODE_TITLES[m]}>
              <input type="checkbox" checked={mode === m} onChange={() => pickMode(m)} />
              <span className="runscope-item-text">
                {MODE_LABELS[m]}
                {/* What the mode brings with it. This was one shared line while
                    every mode ran all five checks — true then, wrong the moment
                    they stopped agreeing. What a mode runs is most of what
                    choosing it means, so it belongs against the name rather than
                    in a footnote averaging over them.
                    Derived rather than written out: the built-in suite from
                    modeRunsTests, the categories from IGNORED_BY_MODE, so
                    neither can drift from the run. The suite leads because it is
                    the biggest thing a mode either does or does not do.
                    UNLISTED_BY_MODE takes names back out where saying them was
                    not earning its place, and MODE_SUBLINES replaces the line
                    outright for the one mode where none of this is the point —
                    see both in SiteCells. */}
                <em className="runscope-with">
                  {MODE_SUBLINES[m] ??
                    (checksIncluded(m).length
                      ? `with ${[
                          ...(modeRunsTests(m) ? ['Functionality'] : []),
                          ...checksIncluded(m),
                        ].join(', ')}`
                      : 'the 12 tests only — no extra checks')}
                </em>
              </span>
            </label>
          ))}

          <p className="runscope-note">
            The mode decides its own checks, and each one adds to the run time. Changing the
            mode later, on the site&rsquo;s row, changes them with it.
          </p>
        </div>
      ) : null}
    </div>
  );
}
