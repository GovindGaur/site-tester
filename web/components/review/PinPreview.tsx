'use client';

// The card that appears when a reviewer rests the pointer on a pin.
//
// ---------------- Why it replaced a tooltip ----------------
//
// The pin used to carry a `data-tip`, which meant one line of plain text, which
// meant it could say the author's name and nothing else. The name is the least
// useful half of a comment: scanning a page with a dozen pins on it, what you
// want is *what each one says*, and the only way to learn that was to click
// every pin in turn and read the thread.
//
// ---------------- Why it cannot be pointed at ----------------
//
// `pointer-events: none`, deliberately. A preview the pointer can enter has to
// bridge the gap between the pin and the card — cross it and the pin's own
// hover ends, so without a grace area the card flickers shut on the way to it —
// and then has to decide what "hovered" means once the pointer is inside. None
// of that buys anything here: replying and resolving live in the thread, which
// is one click away and always was. This card is for reading.
//
// ---------------- Why it is Tailwind on a page that is not ----------------
//
// review.css is unlayered, so it outranks every utility — see the layer note at
// the top of web/styles/tailwind.css. What makes this safe anyway is that it
// only styles three bare elements (`html, body`, `body`, `main`) and is
// otherwise entirely class-based: carry none of its class names and none of it
// can reach this card. IdentityDialog does the same thing on the same page.
//
// The values below are lifted from `.thread` in review.css rather than invented,
// because the two cards are the same object in two states — one being skimmed,
// one being read — and they had better look it.

import type { Ref } from 'react';
import { timeAgoReview } from '@/lib/format';
import type { ReviewComment } from '@/types';

// Narrower than the thread's 304px. It holds three lines and no controls, and a
// preview that matches the real card's footprint reads as the real card — which
// invites a click into it that `pointer-events: none` is about to swallow.
const SHELL =
  'pointer-events-none absolute z-[7] w-[272px] max-w-[calc(100%_-_16px)] overflow-hidden ' +
  'rounded-xl border border-[var(--line)] bg-[var(--panel)] text-[var(--text)] ' +
  'shadow-[0_14px_38px_rgba(0,0,0,.26)]';

const HEAD =
  'flex items-center gap-2 border-b border-[var(--line)] bg-[var(--panel2)] ' +
  'px-3 py-[9px] text-[12px] font-bold';

const CHIP = 'h-[21px] w-[21px] flex-none rounded-full text-center text-[11px] font-bold leading-[21px]';

const FOOT = 'mt-1.5 text-[11.5px]';

export function PinPreview({
  comment,
  number,
  replies,
  stale,
  colour,
  ref,
}: {
  comment: ReviewComment;
  /** The pin's number, which is its number across the whole review. */
  number: number;
  replies: number;
  /** The pin sits past the bottom of the page as it is captured now. */
  stale: boolean;
  /** The label's colour, already resolved — this card cannot reach the review. */
  colour: string | null;
  ref: Ref<HTMLDivElement>;
}) {
  const done = comment.status === 'resolved';
  return (
    // aria-hidden because it is a duplicate: the pin's own aria-label already
    // names the comment and its author, and this card appears on a gesture a
    // screen reader user is not making.
    <div ref={ref} className={SHELL} aria-hidden="true">
      <div className={HEAD}>
        <span
          className={
            CHIP + (done ? ' bg-[var(--ok)] text-white' : ' bg-[var(--accent)] text-[var(--on-accent)]')
          }
        >
          {number}
        </span>
        <span>{comment.author}</span>
        <span className="text-[11.5px] font-normal text-[var(--muted)]">
          {timeAgoReview(comment.createdAt)}
        </span>
      </div>

      <div className="p-3">
        {comment.label ? (
          <span
            className="inline-block rounded-full px-[7px] py-px text-[11px] font-semibold text-white"
            style={{ background: colour ?? undefined }}
          >
            {comment.label}
          </span>
        ) : null}

        {/* Three lines and then an ellipsis. A preview that grew to the length
            of the comment would cover the page it is describing, which is the
            one thing on screen the reviewer is trying to look at. */}
        <p
          className={
            (comment.label ? 'mt-1.5' : 'mt-0') +
            ' mb-0 line-clamp-3 text-[13px] break-words whitespace-pre-wrap'
          }
        >
          {comment.body}
        </p>

        {/* Attached images are counted, not shown. The card is a glance on the
            way past — loading two screenshots into it would make hovering the
            expensive thing on the page, and the pictures are right there on the
            thread one click away. */}
        {comment.files?.length || replies ? (
          <div className={FOOT + ' text-[var(--muted)]'}>
            {[
              comment.files?.length
                ? `📎 ${comment.files.length} ${comment.files.length === 1 ? 'image' : 'images'}`
                : null,
              replies ? `${replies} ${replies === 1 ? 'reply' : 'replies'}` : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          </div>
        ) : null}

        {done && comment.resolvedBy ? (
          <div className={FOOT + ' text-[var(--ok)]'}>✓ Resolved by {comment.resolvedBy}</div>
        ) : null}

        {stale ? (
          <div className={FOOT + ' text-[var(--err)]'}>
            This pin is past the end of the page now.
          </div>
        ) : null}
      </div>
    </div>
  );
}
