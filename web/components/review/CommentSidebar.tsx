'use client';

// The comment list, and the one comment being read.
//
// ---------------- Why it is its own file ----------------
//
// It used to be forty lines at the bottom of ReviewPage: a count, a filter
// dropdown with three options, and a card per comment. That was the right size
// for a review with four notes on it, which is the size every review is until
// it is signed off — and then a client goes through a page properly, leaves
// twenty, and the column becomes a scroll with no way to find anything in it.
//
// What is here is the finding: search, the status chips, sort, filter, and the
// grouping by page. None of it is state ReviewPage needs — it is entirely about
// how this column is being read right now — so it lives here, and the page
// keeps only what the *stage* also cares about: which comment is selected.
//
// ---------------- The two views ----------------
//
// A list, and a detail. They are the same column, not a panel beside it: this
// floats over the page under review, and the page is the thing the reviewer
// came to look at — a second column would take another third of it.
//
// The detail is opened by `selected`, which the pins set too. So clicking a
// marker on the page and clicking a card in the list arrive at the same screen,
// and the ‹ Back that leaves it is the same gesture in both cases.

import { useMemo, useState } from 'react';
import { Icon } from '@/components/shell/Icons';
import { useLightbox } from '@/components/Lightbox';
import { CommentBody, MentionBox, splitMentions } from './MentionBox';
import { Picker, type PickerOption } from './Picker';
import { avatarTint, initials } from './people';
import { deviceIcon } from './devices';
import { timeAgoReview } from '@/lib/format';
import {
  AttachButton,
  PendingThumbs,
  Thumbs,
  readPicked,
  type PendingFile,
} from './Attachments';
import type {
  PublicReview,
  ReviewComment,
  ReviewCommentStatus,
  ReviewCommentStatusOption,
  ReviewDevice,
} from '@/types';

/* ---------------- Sorting ----------------
   Four orders, because there are four different questions being asked of the
   same list: what is new, what came first, what is at the top of the page, and
   what still needs doing. */
type Sort = 'newest' | 'oldest' | 'position' | 'status';

const SORTS: { key: Sort; label: string }[] = [
  { key: 'newest', label: 'Newest first' },
  { key: 'oldest', label: 'Oldest first' },
  { key: 'position', label: 'Down the page' },
  { key: 'status', label: 'By status' },
];

// Fallback vocabulary, used only if an API older than this page is answering —
// the real list arrives as `statuses` on the review. Without it the chips row
// would be empty and every comment would look unfiled, which reads as data
// loss rather than as the version skew it is. The banner at the top of
// ReviewPage says which it is.
const FALLBACK_STATUSES: ReviewCommentStatusOption[] = [
  { key: 'active', label: 'Active', colour: '#2563eb' },
  { key: 'in_progress', label: 'In Progress', colour: '#d97706' },
  { key: 'in_review', label: 'In Review', colour: '#7c3aed' },
  { key: 'resolved', label: 'Resolved', colour: '#059669' },
];

const DONE: ReviewCommentStatus = 'resolved';

/* ---------------- Colours a new label can take ----------------
   Eight, not a colour wheel. A label is a 11px pill with white text on it, and
   most of the spectrum fails that at a glance — pale yellows and greens are
   unreadable, and two neighbouring blues are two labels nobody can tell apart.
   These are spaced around the wheel and all dark enough to carry white.

   The stored column takes any six hex digits — see validateLabel — so a colour
   set from the Labels panel keeps working; this is what the `+` offers, not
   what the app allows. */
const LABEL_COLOURS = [
  '#dc2626', '#ea580c', '#d97706', '#059669',
  '#0891b2', '#2563eb', '#7c3aed', '#be185d',
];

export interface CommentSidebarProps {
  api: string;
  data: PublicReview;
  /** Top-level comments only. Replies are reached through `repliesTo`. */
  comments: ReviewComment[];
  repliesTo: (id: number) => ReviewComment[];
  /** The number drawn on this comment's pin. Stable across the whole review. */
  numberOf: (c: ReviewComment) => number;
  colourFor: (label: string) => string;
  selected: number | null;
  onSelect: (id: number | null) => void;
  /** Walk the frame to the page a comment was left on. */
  onGoToPage: (path: string) => void;
  onClose: () => void;
  /**
   * Which statuses to show. Empty means all of them — see the note where it is
   * declared in ReviewPage. It lives up there because the pins on the page are
   * drawn through it too: ticking Active is how the finished markers come off
   * the page, not merely off this list.
   */
  statusFilter: Set<string>;
  onStatusFilter: (next: Set<string>) => void;
  /** True while a write is in flight — every button that writes is disabled. */
  saving: boolean;
  /** Each resolves true when the change stuck, so the box can clear itself. */
  onStatus: (id: number, to: ReviewCommentStatus) => Promise<boolean>;
  onAssign: (id: number, to: string | null) => Promise<boolean>;
  onLabel: (id: number, to: string | null) => Promise<boolean>;
  /**
   * Add to the review's vocabulary and tag this comment with it. Resolves
   * false when it was refused — a duplicate name comes back as the existing
   * label and counts as success, so the reviewer gets the tag either way.
   */
  onNewLabel: (id: number, name: string, colour: string) => Promise<boolean>;
  onReply: (
    id: number,
    body: string,
    files: PendingFile[],
    mentions: string[]
  ) => Promise<boolean>;
}

export function CommentSidebar(props: CommentSidebarProps) {
  const { api, data, comments, numberOf, selected, onSelect, onClose } = props;

  const statuses = data.statuses?.length ? data.statuses : FALLBACK_STATUSES;

  // Empty means no filter at all rather than nothing — an empty set reads as
  // "I have not narrowed this", and a column that answers that with a blank
  // screen looks broken. It is also what Show all leaves behind, which is why
  // that button only has to clear.
  const wanted = props.statusFilter;
  const setWanted = props.onStatusFilter;

  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<Sort>('newest');
  const [openTool, setOpenTool] = useState<'sort' | 'filter' | null>(null);
  const [byLabel, setByLabel] = useState('');
  const [byAuthor, setByAuthor] = useState('');
  const [byDevice, setByDevice] = useState('');
  const [shut, setShut] = useState<Set<string>>(new Set());

  const statusOf = (key: string) => statuses.find((s) => s.key === key) || null;

  /* ---------------- Narrowing ----------------
     Counts are taken before the status filter and after everything else, so a
     chip says how many comments turning it on would add — not how many are
     showing, which for an unticked chip is always nought. */
  const matching = useMemo(() => {
    const q = query.trim().toLowerCase();
    return comments.filter((c) => {
      if (byLabel && (c.label || '') !== byLabel) return false;
      if (byAuthor && c.author !== byAuthor) return false;
      if (byDevice && (c.device || '') !== byDevice) return false;
      if (!q) return true;
      // The path is searched too: "checkout" is how somebody looks for the
      // feedback on the checkout page, and they should not have to know
      // whether the word is in the note or in the URL.
      return [c.body, c.author, c.label || '', c.path || '', c.assignee || '']
        .join(' ')
        .toLowerCase()
        .includes(q);
    });
  }, [comments, query, byLabel, byAuthor, byDevice]);

  const counts = useMemo(() => {
    const out: Record<string, number> = {};
    for (const s of statuses) out[s.key] = 0;
    for (const c of matching) out[c.status] = (out[c.status] || 0) + 1;
    return out;
  }, [matching, statuses]);

  const shown = useMemo(() => {
    const list = wanted.size ? matching.filter((c) => wanted.has(c.status)) : matching.slice();
    const rank = (c: ReviewComment) => statuses.findIndex((s) => s.key === c.status);
    const time = (c: ReviewComment) => Date.parse(c.createdAt) || 0;
    list.sort((a, b) => {
      if (sort === 'newest') return time(b) - time(a);
      if (sort === 'oldest') return time(a) - time(b);
      // Down the page, then across it. A comment with no pin — a general note
      // about the page — has no position, so it sits at the end rather than at
      // the top, which is where a null would otherwise put it.
      if (sort === 'position') {
        const ay = a.yPx ?? Infinity;
        const by = b.yPx ?? Infinity;
        return ay === by ? (a.xPct ?? 0) - (b.xPct ?? 0) : ay - by;
      }
      return rank(a) - rank(b) || time(b) - time(a);
    });
    return list;
  }, [matching, wanted, sort, statuses]);

  /* ---------------- Grouping ----------------
     By the page the comment was left on. A review is a whole site: twenty notes
     across six pages is six short lists somebody can work through, and one list
     of twenty that silently changes subject. Insertion order is kept, so the
     groups follow whatever the sort decided rather than re-sorting themselves
     alphabetically underneath it. */
  const groups = useMemo(() => {
    const out = new Map<string, ReviewComment[]>();
    for (const c of shown) {
      const key = c.path || data.entryPath || '/';
      const at = out.get(key);
      if (at) at.push(c);
      else out.set(key, [c]);
    }
    return [...out.entries()];
  }, [shown, data.entryPath]);

  const authors = useMemo(
    () => [...new Set(comments.map((c) => c.author))].sort((a, b) => a.localeCompare(b)),
    [comments]
  );

  const narrowed = !!(query.trim() || wanted.size || byLabel || byAuthor || byDevice);

  const clearAll = () => {
    setQuery('');
    setWanted(new Set());
    setByLabel('');
    setByAuthor('');
    setByDevice('');
  };

  const toggleStatus = (key: string) => {
    const next = new Set(wanted);
    if (!next.delete(key)) next.add(key);
    setWanted(next);
  };

  const open = selected === null ? null : comments.find((c) => c.id === selected) || null;

  /* ---------------- The detail ----------------
     `shown` is what Back returns to, so "1 of 4" counts the list as it is
     currently narrowed rather than the whole review. Stepping past the end of a
     filtered list would be a surprise; there is nothing past the end. */
  if (open) {
    const at = shown.findIndex((c) => c.id === open.id);
    return (
      <div className="side" id="side">
        <CommentDetail
          {...props}
          statuses={statuses}
          comment={open}
          /* Absent from the narrowed list — it was opened from its pin, and
             the filter excludes it — so there is no position to step through.
             Shown anyway: the reviewer pointed at it. */
          position={at < 0 ? null : { index: at, total: shown.length }}
          onStep={(delta) => {
            if (at < 0) return;
            const next = shown[at + delta];
            if (next) onSelect(next.id);
          }}
          onBack={() => onSelect(null)}
        />
      </div>
    );
  }

  return (
    <div className="side" id="side">
      <header>
        <strong id="count">
          {comments.length
            ? `${comments.length} comment${comments.length === 1 ? '' : 's'}`
            : 'No comments yet'}
        </strong>
        <div className="spacer" />
        <button
          type="button"
          className="sideclose"
          onClick={onClose}
          aria-label="Hide the comment list"
          title="Hide the comment list"
        >
          ✕
        </button>
      </header>

      {comments.length ? (
        <div className="tools">
          <label className="search">
            <Icon name="search" className="icon" />
            <input
              type="search"
              value={query}
              placeholder={`Search ${comments.length} comment${comments.length === 1 ? '' : 's'}…`}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="Search comments"
            />
          </label>

          <div className="toolhead">
            <span>Status</span>
            {narrowed ? (
              <button type="button" className="linky" onClick={clearAll}>
                Show all
              </button>
            ) : null}
          </div>
          <div className="chips">
            {statuses.map((s) => {
              const on = wanted.has(s.key);
              return (
                <button
                  key={s.key}
                  type="button"
                  className={'chip' + (on ? ' on' : '')}
                  aria-pressed={on}
                  onClick={() => toggleStatus(s.key)}
                >
                  <span className="dot" style={{ background: s.colour }} />
                  <span className="lbl">{s.label}</span>
                  <span className="n">{counts[s.key] || 0}</span>
                </button>
              );
            })}
          </div>

          <div className="toolrow">
            <button
              type="button"
              className={'toolbtn' + (openTool === 'sort' ? ' on' : '')}
              aria-expanded={openTool === 'sort'}
              onClick={() => setOpenTool(openTool === 'sort' ? null : 'sort')}
            >
              <Icon name="sort" className="icon" />
              Sort
            </button>
            <button
              type="button"
              className={
                'toolbtn' +
                (openTool === 'filter' ? ' on' : '') +
                (byLabel || byAuthor || byDevice ? ' set' : '')
              }
              aria-expanded={openTool === 'filter'}
              onClick={() => setOpenTool(openTool === 'filter' ? null : 'filter')}
            >
              <Icon name="filter" className="icon" />
              Filter
            </button>
          </div>

          {openTool === 'sort' ? (
            <div className="pop">
              {SORTS.map((s) => (
                <button
                  key={s.key}
                  type="button"
                  className={'popitem' + (sort === s.key ? ' on' : '')}
                  onClick={() => {
                    setSort(s.key);
                    setOpenTool(null);
                  }}
                >
                  {s.label}
                </button>
              ))}
            </div>
          ) : null}

          {openTool === 'filter' ? (
            <div className="pop fields">
              <label>
                <span>Label</span>
                <select value={byLabel} onChange={(e) => setByLabel(e.target.value)}>
                  <option value="">Any</option>
                  {data.labels.map((l) => (
                    <option key={l.name} value={l.name}>
                      {l.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span>Author</span>
                <select value={byAuthor} onChange={(e) => setByAuthor(e.target.value)}>
                  <option value="">Anyone</option>
                  {authors.map((a) => (
                    <option key={a} value={a}>
                      {a}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span>Left on</span>
                <select value={byDevice} onChange={(e) => setByDevice(e.target.value)}>
                  <option value="">Any width</option>
                  {data.devices.map((d) => (
                    <option key={d.key} value={d.key}>
                      {d.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="list" id="list">
        {!data.canComment ? <div className="notice">{data.reason}</div> : null}

        {!shown.length ? (
          <div className="empty">
            {!comments.length
              ? data.canComment
                ? 'Click anywhere on the page to leave your first comment.'
                : data.reason || 'This review is not accepting comments.'
              : 'Nothing matches what you are looking for.'}
          </div>
        ) : (
          groups.map(([path, list]) => {
            const closed = shut.has(path);
            return (
              <section className="group" key={path}>
                <button
                  type="button"
                  className={'grouphead' + (closed ? ' shut' : '')}
                  aria-expanded={!closed}
                  onClick={() =>
                    setShut((prev) => {
                      const next = new Set(prev);
                      if (!next.delete(path)) next.add(path);
                      return next;
                    })
                  }
                >
                  <Icon name="chevron" className="icon caret" />
                  <span className="path">{path}</span>
                  <span className="n">{list.length}</span>
                </button>
                {closed
                  ? null
                  : list.map((c) => (
                      <CommentCard
                        key={c.id}
                        api={api}
                        comment={c}
                        number={numberOf(c)}
                        replies={props.repliesTo(c.id).length}
                        status={statusOf(c.status)}
                        device={data.devices.find((d) => d.key === c.device) || null}
                        colour={c.label ? props.colourFor(c.label) : null}
                        onOpen={() => onSelect(c.id)}
                      />
                    ))}
              </section>
            );
          })
        )}
      </div>
    </div>
  );
}

/* ---------------- One card in the list ----------------
   Scannable, not readable: the body is clamped to three lines and the controls
   are gone. Everything you can *do* to a comment lives in the detail, one
   click away — a card with four buttons on it is a card you have to read
   before you can skip it. */
function CommentCard({
  api,
  comment: c,
  number,
  replies,
  status,
  device,
  colour,
  onOpen,
}: {
  api: string;
  comment: ReviewComment;
  number: number;
  replies: number;
  status: ReviewCommentStatusOption | null;
  device: ReviewDevice | null;
  colour: string | null;
  onOpen: () => void;
}) {
  return (
    <div
      className={'cmt' + (c.status === DONE ? ' resolved' : '')}
      data-cid={c.id}
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpen();
        }
      }}
    >
      <div className="top">
        {/* The number is what pairs a card with its marker on the page; the
            colour says which status it is, and deliberately does not match the
            pin. A pin is drawn over somebody else's website and is lime for a
            measured reason — see `.pin` in review.css — and four statuses in
            four ordinary colours would undo that. Here the disc sits on our own
            panel, where the only job is telling four states apart.

            White text is set with the colour rather than left to the
            stylesheet: the default pairing is for the accent, and these four
            are all dark enough to carry white. */}
        <span className="num" style={status ? { background: status.colour, color: '#fff' } : undefined}>
          {number}
        </span>
        <span className="author">{c.author}</span>
        <span className="when">{timeAgoReview(c.createdAt)}</span>
        {/* Which layout it was left on. A shape rather than the word, because
            it repeats on every card and "on desktop" four times down a column
            is noise — but the name still travels, in the tooltip and to a
            screen reader, because an icon on its own is a guess.

            It matters more than it looks: a pin is a position on one rendering
            of one page, so a comment left on the phone layout is not shown on
            the desktop one. Without this the card gives no hint why its marker
            is not on the page in front of you. */}
        {device ? (
          <span className="dev" title={'Left on ' + device.label} aria-label={'Left on ' + device.label}>
            <Icon name={deviceIcon(device.key)} className="icon" />
          </span>
        ) : null}
      </div>
      {/* The label sits inside the paragraph so the text wraps around it, which
          is why this is not simply <CommentBody> — the clamp counts lines, and
          a tag on a line of its own would cost one of the three. */}
      <p className="body clamp">
        {c.label ? (
          <>
            <span className="tag" style={{ background: colour || '#6e5c79' }}>
              {c.label}
            </span>{' '}
          </>
        ) : null}
        {splitMentions(c.body, c.mentions || []).map((part, i) =>
          part.mention ? (
            <span className="at" key={i}>
              {part.text}
            </span>
          ) : (
            <span key={i}>{part.text}</span>
          )
        )}
      </p>
      <Thumbs api={api} files={c.files} size={64} />
      <div className="foot">
        {status ? <span className="state">{status.label}</span> : null}
        {c.assignee ? (
          <span className="who" title={'Assigned to ' + c.assignee}>
            <Icon name="user" className="icon" />
            {c.assignee}
          </span>
        ) : null}
        {replies ? (
          <span className="who">
            <Icon name="message" className="icon" />
            {replies}
          </span>
        ) : null}
      </div>
    </div>
  );
}

/* ---------------- The one being read ---------------- */

function CommentDetail({
  api,
  data,
  comment: c,
  statuses,
  numberOf,
  colourFor,
  repliesTo,
  position,
  saving,
  onStep,
  onBack,
  onGoToPage,
  onStatus,
  onAssign,
  onLabel,
  onNewLabel,
  onReply,
}: CommentSidebarProps & {
  comment: ReviewComment;
  statuses: ReviewCommentStatusOption[];
  position: { index: number; total: number } | null;
  onStep: (delta: number) => void;
  onBack: () => void;
}) {
  const [body, setBody] = useState('');
  const [files, setFiles] = useState<PendingFile[]>([]);
  const [mentions, setMentions] = useState<string[]>([]);
  const [pickError, setPickError] = useState<string | null>(null);
  const [tagging, setTagging] = useState(false);
  const [making, setMaking] = useState(false);
  const [newName, setNewName] = useState('');
  const [newColour, setNewColour] = useState(LABEL_COLOURS[0]);

  const replies = repliesTo(c.id);
  const path = c.path || data.entryPath || '/';
  const device = data.devices.find((d) => d.key === c.device) || null;
  // Absent, not merely empty, when an API older than this page is answering.
  // The skew banner at the top of ReviewPage says so, but it has to still be
  // readable to be read — a page that threw here would show nothing at all.
  const assignees = data.assignees || [];
  // Whether this viewer may add to the vocabulary. The roster is the tell:
  // `assignees` is filled in only for a backoffice session, which is exactly
  // the gate the label route applies — so a guest is shown the picker without
  // the form rather than a form whose Create button would 403.
  const canMakeLabels = assignees.length > 0;

  async function pick(picked: File[]) {
    if (!picked.length) return;
    try {
      const { items, error } = await readPicked(picked, files, data.upload);
      setPickError(error);
      if (items.length) setFiles([...files, ...items]);
    } catch {
      setPickError('That file could not be read.');
    }
  }

  async function send() {
    if (!body.trim()) return;
    // The picked ids are filtered against what is still in the text: naming
    // somebody and then deleting the words is a change of mind, and it should
    // not still email them.
    const named = mentions.filter((id) => {
      const person = data.people?.find((p) => p.id === id);
      return person && body.includes('@' + person.name);
    });
    if (await onReply(c.id, body, files, named)) {
      setBody('');
      setFiles([]);
      setMentions([]);
      setPickError(null);
    }
  }

  return (
    <>
      <header className="detailhead">
        <button type="button" className="linky back" onClick={onBack}>
          <Icon name="chevron" className="icon back" />
          Back
        </button>
        <div className="spacer" />
        {position ? (
          <span className="step">
            <button
              type="button"
              disabled={position.index <= 0}
              onClick={() => onStep(-1)}
              aria-label="Previous comment"
              title="Previous comment"
            >
              <Icon name="chevron" className="icon back" />
            </button>
            <span>
              {position.index + 1} of {position.total}
            </span>
            <button
              type="button"
              disabled={position.index >= position.total - 1}
              onClick={() => onStep(1)}
              aria-label="Next comment"
              title="Next comment"
            >
              <Icon name="chevron" className="icon" />
            </button>
          </span>
        ) : null}
      </header>

      <div className="list detail">
        <div className="who">
          {/* The number and the face, overlapping. Two different questions —
              *which* comment this is, and *whose* it is — and putting them in
              one cluster answers both in the space the number used to take.
              The number keeps its status colour, so the pair also says where
              the comment has got to. */}
          <span className="faces">
            <span
              className="num"
              style={{ background: statuses.find((s) => s.key === c.status)?.colour, color: '#fff' }}
            >
              {numberOf(c)}
            </span>
            <span className="face" style={{ background: avatarTint(c.author) }} aria-hidden="true">
              {initials(c.author)}
            </span>
          </span>
          <strong>{c.author}</strong>
          <span className="when">{timeAgoReview(c.createdAt)}</span>
        </div>
        <CommentBody body={c.body} mentions={c.mentions || []} />
        <Thumbs api={api} files={c.files} />

        {/* Status and assignee, side by side as the two answers to "where has
            this got to". Assignee is only offered to a signed-in user: the
            roster arrives empty for a guest, so there would be nothing to pick
            — and the route refuses them regardless. */}
        <div className="pickers">
          <label>
            <span>
              <Icon name="pulse" className="icon" />
              Status
            </span>
            {/* A listbox of our own rather than a <select>: the colour beside
                each status is what tells In Progress from In Review at a
                glance, and a native option cannot carry one. See Picker. */}
            <Picker
              label="Status"
              value={c.status}
              disabled={saving || !data.canComment}
              options={statuses.map((s): PickerOption => ({
                value: s.key,
                label: s.label,
                dot: s.colour,
              }))}
              onChange={(next) => onStatus(c.id, next as ReviewCommentStatus)}
            />
          </label>
          {assignees.length ? (
            <label>
              <span>
                <Icon name="user" className="icon" />
                Assignee
              </span>
              <Picker
                label="Assignee"
                value={c.assignee || ''}
                disabled={saving}
                placeholder="Unassigned"
                options={[
                  { value: '', label: 'Unassigned' },
                  ...assignees.map((u): PickerOption => ({
                    value: u,
                    label: u,
                    face: { text: initials(u), tint: avatarTint(u) },
                  })),
                ]}
                onChange={(next) => onAssign(c.id, next || null)}
              />
            </label>
          ) : c.assignee ? (
            // A guest cannot change it, but should still be told somebody has
            // it — that is the whole answer they are waiting for.
            <label>
              <span>
                <Icon name="user" className="icon" />
                Assignee
              </span>
              <div className="flat">{c.assignee}</div>
            </label>
          ) : null}
        </div>

        {/* Where it was left. The thumbnail is a 1:1 crop of the capture around
            the pin, not a shrunk page: at this size a whole page is a grey
            smudge, and the point is to recognise the thing being talked about. */}
        <div className="where">
          <PinThumb
            api={api}
            comment={c}
            width={device?.width || null}
            label={path + (device ? ' at ' + device.label : '')}
            badge={numberOf(c)}
            tint={statuses.find((s) => s.key === c.status)?.colour}
          />
          <div className="facts">
            <button type="button" className="linky" onClick={() => onGoToPage(path)}>
              Comment left on {path}
            </button>
            {c.env?.browser || c.env?.os ? (
              <span>{[c.env.browser, c.env.os].filter(Boolean).join(' · ')}</span>
            ) : null}
            <span>{[device?.label, c.env?.screen].filter(Boolean).join(' · ')}</span>
          </div>
        </div>

        <div className="labels">
          <span className="head">
            <Icon name="tag" className="icon" />
            Labels
          </span>
          {c.label ? (
            <button
              type="button"
              className="tag removable"
              style={{ background: colourFor(c.label) }}
              disabled={saving || !data.canComment}
              title="Remove this label"
              onClick={() => onLabel(c.id, null)}
            >
              {c.label} ✕
            </button>
          ) : null}
          {/* Offered even on a review with no labels yet, so long as somebody
              signed in is looking — that is the case where making one matters
              most, and the old condition hid the control exactly then. */}
          {data.canComment && (data.labels.length > 0 || canMakeLabels) ? (
            <button
              type="button"
              className="addlabel"
              aria-label="Add a label"
              title="Add a label"
              onClick={() => setTagging(!tagging)}
            >
              <Icon name="plus" className="icon" />
            </button>
          ) : null}
        </div>
        {tagging ? (
          <div className="pop">
            {/* One at a time: a comment carries a single label, so picking a
                second replaces the first rather than adding to it. Said here
                because the + suggests otherwise. */}
            {data.labels.map((l) => (
              <button
                key={l.name}
                type="button"
                className={'popitem' + (c.label === l.name ? ' on' : '')}
                onClick={async () => {
                  setTagging(false);
                  await onLabel(c.id, l.name);
                }}
              >
                <span className="dot" style={{ background: l.colour }} />
                {l.name}
              </button>
            ))}

            {/* Making a new one. Signed-in only: a label is not this comment's
                property, it is the list every reviewer after this one will be
                offered. Tagging with an existing label stays open to everyone. */}
            {canMakeLabels ? (
              making ? (
                <form
                  className="newlabel"
                  onSubmit={async (e) => {
                    e.preventDefault();
                    const name = newName.trim();
                    if (!name || saving) return;
                    if (await onNewLabel(c.id, name, newColour)) {
                      setMaking(false);
                      setNewName('');
                      setTagging(false);
                    }
                  }}
                >
                  <input
                    autoFocus
                    value={newName}
                    maxLength={40}
                    placeholder="New label…"
                    aria-label="New label name"
                    onChange={(e) => setNewName(e.target.value)}
                    // Escape closes the form without closing the whole picker,
                    // so a change of mind does not cost the list as well.
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        e.stopPropagation();
                        setMaking(false);
                      }
                    }}
                  />
                  <div className="swatches" role="radiogroup" aria-label="Label colour">
                    {LABEL_COLOURS.map((hex) => (
                      <button
                        key={hex}
                        type="button"
                        role="radio"
                        aria-checked={newColour === hex}
                        aria-label={'Colour ' + hex}
                        className={'swatch' + (newColour === hex ? ' on' : '')}
                        style={{ background: hex }}
                        onClick={() => setNewColour(hex)}
                      />
                    ))}
                  </div>
                  <div className="acts">
                    {/* The pill as it will look, because a dot in a row of
                        swatches does not show what white text does on it. */}
                    <span className="tag" style={{ background: newColour }}>
                      {newName.trim() || 'Preview'}
                    </span>
                    <div className="spacer" />
                    <button type="button" className="ghost" onClick={() => setMaking(false)}>
                      Cancel
                    </button>
                    <button type="submit" className="primary" disabled={!newName.trim() || saving}>
                      Create
                    </button>
                  </div>
                </form>
              ) : (
                <button type="button" className="popitem newlabelopen" onClick={() => setMaking(true)}>
                  <Icon name="plus" className="icon" />
                  New label…
                </button>
              )
            ) : null}
          </div>
        ) : null}

        {c.status === DONE && c.resolvedBy ? (
          <div className="resolved-by">✓ Resolved by {c.resolvedBy}</div>
        ) : null}

        {replies.map((r) => (
          <div className="reply" key={r.id}>
            {/* A row of its own, so the disc sits beside the name rather than
                on the text baseline — an inline 20px circle in a 12.5px line
                drags the whole line down with it. */}
            <div className="rhead">
              <span className="face" style={{ background: avatarTint(r.author) }} aria-hidden="true">
                {initials(r.author)}
              </span>
              <span className="author">{r.author}</span>
              <span className="when">{timeAgoReview(r.createdAt)}</span>
            </div>
            <CommentBody body={r.body} mentions={r.mentions || []} />
            <Thumbs api={api} files={r.files} size={56} />
          </div>
        ))}

        {data.canComment ? (
          <div className="replybox">
            <MentionBox
              placeholder="Add a reply… use @ to bring somebody in"
              value={body}
              onChange={setBody}
              people={data.people || []}
              picked={mentions}
              onPicked={setMentions}
            />
            <PendingThumbs
              items={files}
              onRemove={(key) => setFiles((all) => all.filter((f) => f.key !== key))}
            />
            {pickError ? (
              <div className="mt-2 text-[11.5px] text-[var(--err)]">{pickError}</div>
            ) : null}
            <div className="acts">
              <AttachButton
                disabled={saving}
                full={files.length >= (data.upload?.maxFiles ?? 3)}
                onPick={pick}
              />
              <div className="spacer" />
              <button
                type="button"
                className="primary"
                disabled={saving || !body.trim()}
                onClick={send}
              >
                Reply
              </button>
            </div>
          </div>
        ) : null}
      </div>
    </>
  );
}

/* ---------------- The crop under the pin ----------------
   The stored capture, at its natural size, slid so the pin sits in the middle
   of a small window. No new endpoint and no second image: this is the same
   picture the stage is already showing, so it is in the browser's cache by the
   time anybody opens a comment.

   84px of a page is enough to recognise a thing and not enough to read it, so
   it opens: clicking shows the whole capture over the page, at its own scale,
   already scrolled to this pin. A button rather than a link — there is no
   separate URL for "this page at this spot" to hand a new tab.

   Nothing is drawn when the pin has no position — a general note about the
   page — or when the width it was left at is not one this review offers, since
   then there is no natural size to place it against. */
function PinThumb({
  api,
  comment: c,
  width,
  label,
  badge,
  tint,
}: {
  api: string;
  comment: ReviewComment;
  width: number | null;
  /** What to call it in the overlay, e.g. "/sofas at Desktop". */
  label: string;
  /** The pin's number, drawn on the marker in the overlay. */
  badge: number;
  /** The comment's status colour, so the marker matches its card. */
  tint: string | undefined;
}) {
  const lightbox = useLightbox();
  const W = 84;
  const H = 62;
  if (!width || c.xPct === null || c.yPx === null || !c.device) return null;

  // Read out of the comment before the JSX. The guard above narrows `c.xPct`
  // here but not inside the click handler, which is a closure the compiler
  // cannot prove runs before something else reassigns the object.
  const spot = { x: c.xPct * width, y: c.yPx };

  const src =
    api +
    '/shot?device=' +
    encodeURIComponent(c.device) +
    '&path=' +
    encodeURIComponent(c.path || '/');

  return (
    <button
      type="button"
      className="pinthumb"
      style={{ width: W, height: H }}
      title={'See ' + label + ', full size'}
      aria-label={'See ' + label + ', full size'}
      onClick={() =>
        lightbox.open(src, label, { full: true, at: spot, badge: String(badge), tint })
      }
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={src}
        alt=""
        style={{
          width: width + 'px',
          maxWidth: 'none',
          marginLeft: Math.round(W / 2 - spot.x) + 'px',
          marginTop: Math.round(H / 2 - spot.y) + 'px',
        }}
      />
      <span className="spot" />
    </button>
  );
}
