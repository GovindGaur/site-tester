'use client';

// The app's one tooltip. Mounted once by the root layout, so every page gets it
// and no page imports anything.
//
// ---------------- Why this exists at all ----------------
//
// Every hover label in this app used to be the browser's own `title` attribute.
// That is a tooltip the product has no say over: it renders in the OS's font at
// the pointer rather than against the thing it describes, waits about a second
// before appearing, cannot be styled, and looks like a browser artifact sitting
// on top of the page rather than part of it.
//
// ---------------- Why it is not CSS ----------------
//
// The obvious version of this is `[data-tip]::after { content: attr(data-tip) }`
// and no JavaScript. It was written that way first, and it cannot do the job
// here, for one reason that is not going away: a pseudo-element is painted
// inside its own element's box and is clipped by any ancestor that scrolls or
// hides its overflow. The tooltips in this app are mostly on *truncated* text —
// `.surl` on the sites table and `.bar .title` on the review page both being
// `overflow: hidden` with an ellipsis — and the sites table itself sits in
// `.tablewrap { overflow-x: auto }`. So the exact places that most need a
// tooltip are the exact places a CSS one is invisible.
//
// A fixed-position node in a portal has no such ancestor, and it can also do
// the other thing a real tooltip must: notice it is about to go off-screen and
// move.
//
// ---------------- Why it reads `title` ----------------
//
// There are 55 of these across the app. Rather than rewrite every call site —
// and lose, at each one, the accessible name that `title` was quietly also
// providing to an icon-only button — this reads `title` directly and takes the
// attribute off the element only while the bubble is up, then puts it back.
// Nothing about the markup changes, screen readers keep exactly what they had,
// and the native tooltip never gets to fire because the attribute is gone long
// before the browser's own dwell timer.
//
// `data-tip` is honoured first, for anything that wants a tooltip without the
// attribute's other effects — an element already carrying its accessible name
// some other way, for which `title` would be a second, redundant one. The review
// pins used to be the case in point; they show a card now (see PinPreview), so
// nothing reaches for it at the moment. It stays because the next icon-only
// control with its own aria-label will want it, and it is three lines.

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

/**
 * How long the pointer must rest before a tooltip appears.
 *
 * Exported because the review page's pin preview is the same gesture answered
 * with a bigger card, and two hover delays that are nearly the same read as one
 * of them being broken. One number, so they cannot drift.
 */
export const HOVER_DELAY_MS = 380;
/** Gap between the anchor and the bubble, and the caret's own height. */
const GAP = 9;
/** Closest the bubble may come to the edge of the window. */
const EDGE = 8;

type Tip = {
  text: string;
  /** The element the tooltip belongs to. */
  el: HTMLElement;
  /** The anchor's box at the moment the tooltip opened. */
  rect: DOMRect;
  /** Set when the anchor had a `title` we removed and must give back. */
  restore: { el: Element; value: string } | null;
};

export function Tooltips() {
  const [tip, setTip] = useState<Tip | null>(null);
  const [pos, setPos] = useState<{
    left: number;
    top: number;
    below: boolean;
    /** Caret's distance from the bubble's left edge — see the note in the layout effect. */
    caret: number;
  } | null>(null);
  const bubble = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Held in a ref as well as in state: the hide path runs from event handlers
  // that must put a stashed `title` back without waiting for a render.
  const live = useRef<Tip | null>(null);

  useEffect(() => {
    const clearTimer = () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    };

    const hide = () => {
      clearTimer();
      const t = live.current;
      if (t?.restore) t.restore.el.setAttribute('title', t.restore.value);
      live.current = null;
      setTip(null);
      setPos(null);
    };

    const open = (el: HTMLElement) => {
      const data = el.getAttribute('data-tip');
      const native = el.getAttribute('title');
      const text = (data ?? native ?? '').trim();
      if (!text) return;

      // Taking `title` off is what stops the browser drawing its own tooltip
      // underneath ours. It goes back in hide().
      let restore: Tip['restore'] = null;
      if (data == null && native != null) {
        el.removeAttribute('title');
        restore = { el, value: native };
      }
      const next = { text, el, rect: el.getBoundingClientRect(), restore };
      live.current = next;
      setTip(next);
    };

    const onOver = (e: Event) => {
      const el = (e.target as Element | null)?.closest?.('[data-tip], [title]') as HTMLElement | null;
      // Moving within the same anchor must not restart the timer, or a tooltip
      // never appears while the pointer is drifting across a wide button.
      if (el && el === live.current?.el) return;
      hide();
      if (!el) return;
      // An empty title is how several call sites say "nothing to add here".
      if (!(el.getAttribute('data-tip') || el.getAttribute('title') || '').trim()) return;
      clearTimer();
      timer.current = setTimeout(() => open(el), HOVER_DELAY_MS);
    };

    const onOut = (e: Event) => {
      const to = (e as PointerEvent).relatedTarget as Element | null;
      // Leaving for a child of the same anchor is not leaving.
      if (to && live.current?.el?.contains(to)) return;
      hide();
    };

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') hide();
    };

    document.addEventListener('pointerover', onOver, true);
    document.addEventListener('pointerout', onOut, true);
    document.addEventListener('focusin', onOver, true);
    document.addEventListener('focusout', hide, true);
    // A tooltip pinned to a stale rectangle is worse than none, and pressing a
    // control is an answer to whatever the tooltip was explaining.
    document.addEventListener('pointerdown', hide, true);
    window.addEventListener('scroll', hide, true);
    window.addEventListener('resize', hide);
    document.addEventListener('keydown', onKey);

    return () => {
      hide();
      document.removeEventListener('pointerover', onOver, true);
      document.removeEventListener('pointerout', onOut, true);
      document.removeEventListener('focusin', onOver, true);
      document.removeEventListener('focusout', hide, true);
      document.removeEventListener('pointerdown', hide, true);
      window.removeEventListener('scroll', hide, true);
      window.removeEventListener('resize', hide);
      document.removeEventListener('keydown', onKey);
    };
  }, []);

  // Placed after the bubble exists, because where it goes depends on how big it
  // turned out to be. It renders hidden for exactly one frame; `pos` being null
  // is what keeps it invisible until this has run.
  useLayoutEffect(() => {
    if (!tip || !bubble.current) return;
    const box = bubble.current.getBoundingClientRect();
    const r = tip.rect;

    // Above by default. Below only when there is genuinely no room up there but
    // there is down here — a tooltip that flips for the sake of it is harder to
    // follow than one that always sits in the same place.
    const roomAbove = r.top - box.height - GAP >= EDGE;
    const roomBelow = r.bottom + box.height + GAP <= window.innerHeight - EDGE;
    const below = !roomAbove && roomBelow;

    const top = below ? r.bottom + GAP : r.top - box.height - GAP;
    const wanted = r.left + r.width / 2 - box.width / 2;
    const left = Math.min(
      Math.max(wanted, EDGE),
      Math.max(window.innerWidth - box.width - EDGE, EDGE)
    );

    // The caret follows the anchor, not the bubble. Near the left or right edge
    // of the window the bubble is pushed back inside and stops being centred on
    // what it describes; a caret centred on the *bubble* would then be pointing
    // at empty space. Kept a corner's width away from either end so it never
    // hangs off the rounded edge.
    const centre = r.left + r.width / 2 - left;
    const caret = Math.min(Math.max(centre, 12), Math.max(box.width - 12, 12));

    setPos({ left, top, below, caret });
  }, [tip]);

  if (!tip) return null;

  return createPortal(
    <div
      ref={bubble}
      className={'tip' + (pos?.below ? ' below' : '')}
      role="tooltip"
      style={
        pos
          ? ({ left: pos.left, top: pos.top, '--caret': pos.caret + 'px' } as React.CSSProperties)
          : // First frame: laid out where it will roughly land so the measurement
            // is taken at the width it will actually have, but not yet painted.
            { left: 0, top: 0, visibility: 'hidden' }
      }
    >
      {tip.text}
    </div>,
    document.body
  );
}
