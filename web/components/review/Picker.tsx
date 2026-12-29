'use client';

// The Status and Assignee controls on a comment.
//
// ---------------- Why not a <select> ----------------
//
// Because the thing being chosen is a colour as much as a word. "In Progress"
// and "In Review" are two states a comment can be parked in and they read
// alike at a glance; the amber and the purple are what tell them apart, and
// the coloured disc beside each is the whole reason the status row is
// scannable. A native `<option>` cannot carry one — the browser draws that
// menu, and nothing in it can be styled.
//
// What that costs is everything a `<select>` gives away for free, so it is
// paid for here rather than skipped: the trigger and the list are wired as a
// listbox, the arrows move through the options, Enter and Space choose, Escape
// and a click elsewhere close, and focus goes back to the trigger afterwards.
//
// The same component does Assignee, which is the other half of a matched pair.
// One custom control next to one native one looks like a mistake.

import { useEffect, useRef, useState } from 'react';
import { Icon } from '@/components/shell/Icons';

export interface PickerOption {
  value: string;
  label: string;
  /** A status colour, drawn as a disc. */
  dot?: string;
  /** Initials on a disc, for a person. Ignored when `dot` is set. */
  face?: { text: string; tint: string };
}

export function Picker({
  value,
  options,
  onChange,
  disabled,
  label,
  placeholder = 'None',
}: {
  value: string;
  options: PickerOption[];
  onChange: (next: string) => void;
  disabled?: boolean;
  /** Names the control for assistive tech — "Status", "Assignee". */
  label: string;
  placeholder?: string;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  const chosen = options.find((o) => o.value === value) || null;
  // Whether this list deals in people or in statuses. It decides what the
  // "nothing chosen" slot looks like: a person-sized ring among avatars, a
  // status-sized one among dots. Get it wrong and every label in the list
  // starts nine pixels to the left of the others.
  const usesFaces = options.some((o) => o.face);

  // Open on the current value rather than at the top, so the arrows move from
  // where you are instead of from wherever the list happens to start.
  const show = () => {
    setActive(Math.max(0, options.findIndex((o) => o.value === value)));
    setOpen(true);
  };

  const close = (refocus = true) => {
    setOpen(false);
    if (refocus) trigger.current?.focus();
  };

  // Anywhere else on the page closes it. `pointerdown` rather than `click`:
  // the list sits over a page whose own controls are live, and waiting for a
  // full click leaves the menu up through the press.
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);

  const choose = (next: string) => {
    close();
    if (next !== value) onChange(next);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!open) {
      if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        show();
      }
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((i) => (i + 1) % options.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((i) => (i - 1 + options.length) % options.length);
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (options[active]) choose(options[active].value);
    } else if (e.key === 'Tab') {
      // Tabbing away is a decision to leave, not to choose. Close without
      // taking focus back, or the menu traps it.
      close(false);
    }
  };

  return (
    <div className={'picker' + (open ? ' open' : '')} ref={root} onKeyDown={onKeyDown}>
      <button
        type="button"
        ref={trigger}
        className="trigger"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={label + ': ' + (chosen ? chosen.label : placeholder)}
        onClick={() => (open ? close(false) : show())}
      >
        <Face option={chosen} faces={usesFaces} />
        <span className="lbl">{chosen ? chosen.label : placeholder}</span>
        <Icon name="chevron" className="icon caret" />
      </button>

      {open ? (
        <div className="menu" role="listbox" aria-label={label}>
          {options.map((o, i) => (
            <button
              key={o.value}
              type="button"
              role="option"
              aria-selected={o.value === value}
              className={'opt' + (i === active ? ' active' : '') + (o.value === value ? ' on' : '')}
              // The trigger keeps focus so the arrow keys keep working; the
              // pointer only moves the highlight.
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setActive(i)}
              onClick={() => choose(o.value)}
            >
              <Face option={o} faces={usesFaces} />
              <span className="lbl">{o.label}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

// The disc in front of the words: a status colour, a person's initials, or —
// for "Unassigned" and the like — a hollow ring the same size as whatever the
// rest of the list uses, so the labels stay in one column instead of the text
// sliding left on the one row that has nothing to show.
//
// `blank`, not `empty`. review.css already owns `.side .empty` — the "no
// comments yet" placeholder — and it carries `padding: 18px 4px`, which a
// 9px disc inherits and cannot override with a height: border-box makes the
// padding alone the box, and the dot renders 9x36. A tall grey oval where a
// round one belongs, with nothing in this file to explain it.
function Face({ option, faces }: { option: PickerOption | null; faces: boolean }) {
  if (option?.dot) return <span className="dot" style={{ background: option.dot }} />;
  if (option?.face) {
    return (
      <span className="face" style={{ background: option.face.tint }}>
        {option.face.text}
      </span>
    );
  }
  return <span className={(faces ? 'face' : 'dot') + ' blank'} />;
}
