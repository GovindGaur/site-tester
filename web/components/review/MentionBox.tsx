'use client';

// A comment box that knows who the people are.
//
// ---------------- What it has to get right ----------------
//
// Typing `@` opens a list; picking somebody puts their name in the text and
// remembers *which* person that was. Those are two different facts, and the
// second is the one that is easy to lose: the body ends up carrying the string
// "@Saurav Pareek", and there can be two of those. So the picked ids are kept
// beside the text and sent with it — see resolveMentions in lib/reviews.js.
//
// A name typed by hand is not a mention. Only a pick from the list counts,
// because only a pick names a person rather than a spelling. What that costs is
// that someone typing "@priya" from memory gets plain text; what it buys is
// that nobody is ever emailed because their name appeared in a sentence.
//
// ---------------- Why the list is not a popup ----------------
//
// It is positioned under the caret's *line*, not the caret's column. Measuring
// a caret's x inside a textarea means mirroring the whole box into a hidden
// div and re-implementing its wrapping, which is a lot of code to be subtly
// wrong about at the end of a long line. A list pinned to the left of the box
// is never wrong, and nobody has ever struggled to find it.

import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReviewPerson } from '@/types';

export interface MentionBoxProps {
  value: string;
  onChange: (next: string) => void;
  /** Everyone `@` may name — `people` from the review payload. */
  people: ReviewPerson[];
  /**
   * The ids picked so far. Owned by the caller because they travel with the
   * body when it is posted, and the caller is what posts.
   */
  picked: string[];
  onPicked: (next: string[]) => void;
  placeholder?: string;
  id?: string;
  className?: string;
  autoFocus?: boolean;
  onKeyDown?: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void;
}

/**
 * The `@word` being typed at the caret, or null.
 *
 * Only ever *at the caret*, so editing the start of a sentence does not reopen
 * a list for a mention finished ten minutes ago. Only after a space or at the
 * very beginning, so an email address in the middle of a sentence is not read
 * as a mention of "example.com".
 *
 * The query may hold spaces — "Saurav Pa" has to match "Saurav Pareek" — which
 * is what the two-word cap is for: past that it is a sentence, not a name, and
 * the list should get out of the way.
 */
export function mentionQuery(text: string, caret: number): { at: number; query: string } | null {
  const upto = text.slice(0, caret);
  const at = upto.lastIndexOf('@');
  if (at < 0) return null;
  const before = at === 0 ? '' : upto[at - 1];
  if (before && !/\s/.test(before)) return null;
  const query = upto.slice(at + 1);
  if (/\n/.test(query)) return null;
  // A trailing space ends it. Without this the list reopens the instant a pick
  // finishes — the insertion leaves "@Anjali " behind the caret, which is still
  // a perfectly good query for Anjali — so the menu never goes away.
  //
  // It costs nothing: a name half-typed as "@Saurav " closes the list, and the
  // next letter reopens it on "Saurav P". The space is how you say you are
  // done with a word.
  if (/\s$/.test(query)) return null;
  // Two words is a name; three is a sentence that happens to start with @.
  if (query.split(/\s+/).length > 2) return null;
  return { at, query };
}

/**
 * Case-insensitive, matching anywhere in the name, order preserved.
 *
 * You are never in your own list. Picking yourself would insert your own name
 * and notify nobody — the server does not mail a comment's own author — so it
 * is an entry that cannot do anything. Dropped by the server's `me` flag
 * rather than by comparing names, because two people can share a name and
 * matching on it would hide somebody else's namesake along with you.
 */
export function matchPeople(people: ReviewPerson[], query: string) {
  const others = people.filter((p) => !p.me);
  const q = query.trim().toLowerCase();
  if (!q) return others;
  return others.filter((p) => p.name.toLowerCase().includes(q));
}

export function MentionBox({
  value,
  onChange,
  people,
  picked,
  onPicked,
  placeholder,
  id,
  className,
  autoFocus,
  onKeyDown,
}: MentionBoxProps) {
  const box = useRef<HTMLTextAreaElement>(null);
  const [open, setOpen] = useState<{ at: number; query: string } | null>(null);
  const [active, setActive] = useState(0);

  const hits = useMemo(() => (open ? matchPeople(people, open.query) : []), [open, people]);

  // The list must not outlive what it was filtering. Closing on an empty result
  // rather than showing "no matches" keeps `@` usable as an ordinary character
  // — somebody writing an email address should not be fighting a menu.
  useEffect(() => {
    if (open && !hits.length) setOpen(null);
    else setActive((i) => Math.min(i, Math.max(0, hits.length - 1)));
  }, [open, hits.length]);

  const read = (el: HTMLTextAreaElement) => {
    // No selection, or a backwards one, is not a caret to complete at.
    if (el.selectionStart !== el.selectionEnd) return setOpen(null);
    setOpen(mentionQuery(el.value, el.selectionStart));
  };

  function choose(person: ReviewPerson) {
    const el = box.current;
    if (!el || !open) return;
    const after = value.slice(el.selectionStart);
    // A trailing space, so the next word is not swallowed into the name the
    // moment it is typed — and so mentionQuery stops matching this one.
    const next = value.slice(0, open.at) + '@' + person.name + ' ' + after;
    const caret = open.at + person.name.length + 2;

    onChange(next);
    if (!picked.includes(person.id)) onPicked([...picked, person.id]);
    setOpen(null);

    // After React has written the new value, or the browser puts the caret
    // back at the end of the old one.
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(caret, caret);
    });
  }

  return (
    <div className="mentionbox">
      <textarea
        id={id}
        ref={box}
        className={className}
        placeholder={placeholder}
        value={value}
        autoFocus={autoFocus}
        onChange={(e) => {
          onChange(e.target.value);
          read(e.target);
        }}
        onClick={(e) => read(e.currentTarget)}
        onKeyUp={(e) => {
          // Arrows move the caret, which can move it out of a mention — but
          // not while the list is up, where they are the list's keys.
          if (open && ['ArrowUp', 'ArrowDown', 'Enter', 'Tab', 'Escape'].includes(e.key)) return;
          read(e.currentTarget);
        }}
        onBlur={() => {
          // Not immediately: a click on a list item blurs the textarea before
          // the click lands, and closing here first would remove the thing
          // being clicked.
          setTimeout(() => setOpen(null), 120);
        }}
        onKeyDown={(e) => {
          if (open && hits.length) {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setActive((i) => (i + 1) % hits.length);
              return;
            }
            if (e.key === 'ArrowUp') {
              e.preventDefault();
              setActive((i) => (i - 1 + hits.length) % hits.length);
              return;
            }
            // Enter picks while the list is up, so the box's own
            // ctrl+enter-to-send never fires mid-completion.
            if (e.key === 'Enter' || e.key === 'Tab') {
              e.preventDefault();
              e.stopPropagation();
              choose(hits[active]);
              return;
            }
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              setOpen(null);
              return;
            }
          }
          onKeyDown?.(e);
        }}
      />
      {open && hits.length ? (
        <div className="mentions" role="listbox" aria-label="Mention somebody">
          {hits.slice(0, 8).map((p, i) => (
            <button
              key={p.id}
              type="button"
              role="option"
              aria-selected={i === active}
              className={'mention' + (i === active ? ' on' : '')}
              // The textarea must keep the caret: losing it would put the
              // inserted name nowhere.
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setActive(i)}
              onClick={() => choose(p)}
            >
              <span className="face" aria-hidden="true">
                {initials(p.name)}
              </span>
              <span className="nm">{p.name}</span>
              {p.kind === 'user' ? <span className="kind">Team</span> : null}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

// Up to two letters, from the first and last word. "Govind Simul" → GS.
export function initials(name: string) {
  const words = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return '?';
  const first = words[0][0] || '';
  const last = words.length > 1 ? words[words.length - 1][0] || '' : '';
  return (first + last).toUpperCase();
}

/* ---------------- Reading one back ----------------
   Split a body so the names it mentioned can be drawn differently from the
   rest of it.

   Driven by the stored mentions rather than by looking for `@` in the text:
   only a name that was picked from the list is a mention, so only those are
   lit up. Longest first, or "@Sam" would match inside "@Sam Patel" and leave a
   stray " Patel" behind. */
export function splitMentions(body: string, mentions: { name: string }[]) {
  const names = [...new Set((mentions || []).map((m) => m.name).filter(Boolean))].sort(
    (a, b) => b.length - a.length
  );
  if (!names.length) return [{ text: body, mention: false }];

  const escaped = names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const re = new RegExp('@(?:' + escaped.join('|') + ')', 'g');

  const out: { text: string; mention: boolean }[] = [];
  let last = 0;
  for (const hit of body.matchAll(re)) {
    const at = hit.index ?? 0;
    if (at > last) out.push({ text: body.slice(last, at), mention: false });
    out.push({ text: hit[0], mention: true });
    last = at + hit[0].length;
  }
  if (last < body.length) out.push({ text: body.slice(last), mention: false });
  return out;
}

/** A comment's text, with the people it named picked out. */
export function CommentBody({
  body,
  mentions,
  className = 'body',
}: {
  body: string;
  mentions: { name: string }[];
  className?: string;
}) {
  const parts = splitMentions(body, mentions);
  return (
    <p className={className}>
      {parts.map((part, i) =>
        part.mention ? (
          <span className="at" key={i}>
            {part.text}
          </span>
        ) : (
          <span key={i}>{part.text}</span>
        )
      )}
    </p>
  );
}
