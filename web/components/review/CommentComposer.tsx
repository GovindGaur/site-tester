'use client';

// The box a comment is written in, anchored to the pin that has just been
// dropped.
//
// It was inline in ReviewPage until the Compare pane needed the same thing.
// Nothing about writing a comment is particular to the review page — the same
// four controls in the same order, on a card the same size — so the difference
// between the two screens is what they do with what comes out, which is the
// props below and nothing else.
//
// State lives with the caller, deliberately. Both pages already hold the text,
// the mentions and the picked files: the review page keeps a second copy for
// its reply box, and Compare keeps them beside the pin it is about to save. A
// component that owned them would be a third place the same answer lives.

import type { Ref } from 'react';
import { MentionBox } from './MentionBox';
import { AttachButton, PendingThumbs, type PendingFile } from './Attachments';
import type { ReviewLabel, ReviewPerson } from '@/types';

export interface CommentComposerProps {
  /** What the pin about to be saved is numbered. */
  number: number;
  body: string;
  onBody: (value: string) => void;
  /** Who the text has named, as ids — the body carries the words. */
  mentions: string[];
  onMentions: (value: string[]) => void;
  people: ReviewPerson[];
  labels: ReviewLabel[];
  label: string;
  onLabel: (value: string) => void;
  files: PendingFile[];
  onPick: (picked: File[]) => void;
  onRemove: (key: string) => void;
  /** Why the last pick was refused, shown under the box rather than as a toast. */
  attachError: string | null;
  maxFiles: number;
  saving: boolean;
  onCancel: () => void;
  onSave: () => void;
  /** The card itself, so the caller can place it against its pin. */
  ref?: Ref<HTMLDivElement>;
}

export function CommentComposer({
  number,
  body,
  onBody,
  mentions,
  onMentions,
  people,
  labels,
  label,
  onLabel,
  files,
  onPick,
  onRemove,
  attachError,
  maxFiles,
  saving,
  onCancel,
  onSave,
  ref,
}: CommentComposerProps) {
  return (
    // A click anywhere inside — the textarea, the label select — must not be
    // read as a request to move the pin.
    <div className="composer" id="composer" ref={ref} onClick={(e) => e.stopPropagation()}>
      <div className="chead">
        <span className="numchip">{number}</span>New comment
      </div>
      <div className="cbody">
        <MentionBox
          id="newBody"
          placeholder="What needs to change here? Use @ to bring somebody in"
          value={body}
          onChange={onBody}
          people={people}
          picked={mentions}
          onPicked={onMentions}
        />
        {/* The paperclip sits with the label, not with Cancel and Comment.
            Both of these say something *about* the comment, where the buttons
            act on it — and the actions row is only 304px wide, so adding a
            fourth control there wrapped "Esc to cancel" onto two lines. */}
        <div className="row">
          <AttachButton disabled={saving} full={files.length >= maxFiles} onPick={onPick} />
          {labels.length ? (
            <select id="newLabel" value={label} onChange={(e) => onLabel(e.target.value)}>
              <option value="">No label</option>
              {labels.map((l) => (
                <option value={l.name} key={l.name}>
                  {l.name}
                </option>
              ))}
            </select>
          ) : null}
        </div>

        <PendingThumbs items={files} onRemove={onRemove} />
        {attachError ? (
          <div className="mt-2 text-[11.5px] text-[var(--err)]">{attachError}</div>
        ) : null}

        <div className="row actions">
          <span className="chint">Esc to cancel</span>
          <button type="button" className="ghost" id="newCancel" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" id="newSave" disabled={saving} onClick={onSave}>
            Comment
          </button>
        </div>
      </div>
    </div>
  );
}
