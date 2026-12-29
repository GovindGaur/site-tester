'use client';

// One comment being read, on the pin it belongs to: what was said, what is
// attached, who has replied, and the two things anybody does from here —
// reply, and mark it done.
//
// Extracted from ReviewPage for the Compare pane, which reads the same comments
// against the same page. Like the composer beside it, the state stays with the
// caller: the reply box is a second composer, and both pages already hold one.
//
// Still one status button rather than the four-way picker the sidebar has. This
// card is anchored to a pin and is for reading what somebody said; resolving is
// the one thing anybody does from here, and the states in between are a triage
// job done down the list.

import type { Ref } from 'react';
import { CommentBody, MentionBox } from './MentionBox';
import { AttachButton, PendingThumbs, Thumbs, type PendingFile } from './Attachments';
import { timeAgoReview } from '@/lib/format';
import type { ReviewComment, ReviewCommentStatus, ReviewPerson } from '@/types';

export interface CommentThreadProps {
  comment: ReviewComment;
  /** Its number on the page, which is its number across the whole review. */
  number: number;
  replies: ReviewComment[];
  /** Where an attached image is fetched from — `/api/review/:token`. */
  api: string;
  /** The label's colour, already resolved: this card cannot reach the review. */
  colour: string | null;
  /** False on a review that is closed, paused or past its deadline. */
  canComment: boolean;
  people: ReviewPerson[];

  /** Whether the reply box is open on this comment. */
  replying: boolean;
  onReplyOpen: () => void;
  onReplyCancel: () => void;
  replyBody: string;
  onReplyBody: (value: string) => void;
  replyMentions: string[];
  onReplyMentions: (value: string[]) => void;
  replyFiles: PendingFile[];
  onReplyPick: (picked: File[]) => void;
  onReplyRemove: (key: string) => void;
  attachError: string | null;
  maxFiles: number;

  saving: boolean;
  onReplySave: () => void;
  onStatus: (to: ReviewCommentStatus) => void;
  onClose: () => void;
  ref?: Ref<HTMLDivElement>;
}

export function CommentThread({
  comment,
  number,
  replies,
  api,
  colour,
  canComment,
  people,
  replying,
  onReplyOpen,
  onReplyCancel,
  replyBody,
  onReplyBody,
  replyMentions,
  onReplyMentions,
  replyFiles,
  onReplyPick,
  onReplyRemove,
  attachError,
  maxFiles,
  saving,
  onReplySave,
  onStatus,
  onClose,
  ref,
}: CommentThreadProps) {
  const done = comment.status === 'resolved';
  return (
    <div className="thread" id="thread" ref={ref} onClick={(e) => e.stopPropagation()}>
      <div className="chead">
        <span className={'numchip' + (done ? ' done' : '')}>{number}</span>
        <span className="who">{comment.author}</span>
        <span className="when">{timeAgoReview(comment.createdAt)}</span>
        <button
          type="button"
          className="threadclose"
          onClick={onClose}
          aria-label="Close this comment"
          title="Close"
        >
          ✕
        </button>
      </div>
      <div className="cbody">
        {comment.label ? (
          <span className="tag" style={{ background: colour ?? undefined }}>
            {comment.label}
          </span>
        ) : null}
        <CommentBody body={comment.body} mentions={comment.mentions || []} />
        <Thumbs api={api} files={comment.files} />

        {done && comment.resolvedBy ? (
          <div className="resolved-by">✓ Resolved by {comment.resolvedBy}</div>
        ) : null}

        {replies.map((r) => (
          <div className="reply" key={r.id}>
            <span className="author">{r.author}</span>{' '}
            <span className="when">{timeAgoReview(r.createdAt)}</span>
            <CommentBody body={r.body} mentions={r.mentions || []} />
            <Thumbs api={api} files={r.files} size={72} />
          </div>
        ))}

        {canComment ? (
          replying ? (
            <div className="replybox">
              <MentionBox
                id="replyBody"
                placeholder="Reply… use @ to bring somebody in"
                value={replyBody}
                onChange={onReplyBody}
                people={people}
                picked={replyMentions}
                onPicked={onReplyMentions}
              />
              <PendingThumbs items={replyFiles} onRemove={onReplyRemove} />
              {attachError ? (
                <div className="mt-2 text-[11.5px] text-[var(--err)]">{attachError}</div>
              ) : null}
              <div className="row actions">
                <AttachButton
                  disabled={saving}
                  full={replyFiles.length >= maxFiles}
                  onPick={onReplyPick}
                />
                {/* `.row.actions` is justify-end, so this empty `.chint` is the
                    flex:1 spacer that keeps the paperclip on the left. There is
                    no hint text to put in it here — a reply box has no Esc
                    line. */}
                <span className="chint" />
                <button type="button" className="ghost" onClick={onReplyCancel}>
                  Cancel
                </button>
                <button type="button" disabled={saving} onClick={onReplySave}>
                  Reply
                </button>
              </div>
            </div>
          ) : (
            <div className="row actions">
              <button type="button" className="ghost" onClick={onReplyOpen}>
                ↩ Reply
              </button>
              <button
                type="button"
                className="ghost"
                onClick={() => onStatus(done ? 'active' : 'resolved')}
              >
                {done ? '↺ Reopen' : '✓ Resolve'}
              </button>
            </div>
          )
        ) : null}
      </div>
    </div>
  );
}
