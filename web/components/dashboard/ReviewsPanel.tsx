'use client';

// A review is a page put in front of somebody for comment — the half of sign-off
// no crawler can do. Everything here is the sender's side of it; the reviewer
// sees /review and needs no account.

import { useCallback, useEffect, useRef, useState } from 'react';
import { api, downloadResponse, errorText, send } from '@/lib/api';
import { Stamp, StampHint } from '@/components/Stamp';
import { copyText, SectionHeading } from './Field';
import { ReviewNotifyChips } from './NotifyPanel';
import { useDialog } from '@/components/Dialog';
import { useToast } from '@/components/Toasts';
import { Thumbs } from '@/components/review/Attachments';
import type { ReviewComment, ReviewRow, ReviewsResponse, Site } from '@/types';

const REVIEW_STATE_PILL: Record<string, string> = {
  open: 'pass',
  paused: 'error',
  expired: 'error',
  closed: 'paused',
};

export function ReviewsPanel({
  sites,
  onCountChanged,
}: {
  sites: Site[];
  onCountChanged: () => void;
}) {
  const toast = useToast();
  const { confirm } = useDialog();
  const [d, setD] = useState<ReviewsResponse | null>(null);
  const [error, setError] = useState('');
  const [openReviewId, setOpenReviewId] = useState<number | null>(null);
  const [share, setShare] = useState<{ url: string; captureError?: string } | null>(null);
  const [creating, setCreating] = useState(false);
  const shareRef = useRef<HTMLInputElement>(null);

  const [url, setUrl] = useState('');
  const [title, setTitle] = useState('');
  const [siteId, setSiteId] = useState('');
  const [labelName, setLabelName] = useState('');
  // The colour a new label starts at, and the one most people keep. --gold's
  // value, so an unedited label matches the rest of the app. Lime-700 and not
  // the brand lime itself: a label is a small swatch with its name beside it on
  // white, and #c2ff85 is 1.3:1 there.
  const [labelColour, setLabelColour] = useState('#4d7c0f');

  const load = useCallback(async () => {
    try {
      const data = await api<ReviewsResponse>('/api/reviews');
      setD(data);
      setError('');
    } catch (e) {
      setError(errorText(e));
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  if (error) return <div className="muted">Could not load reviews: {error}</div>;
  if (!d) return <>Loading…</>;

  async function createReview(e: React.FormEvent) {
    e.preventDefault();
    if (!url.trim()) {
      toast('Which page?');
      return;
    }
    // Capture is a real page load, so this is seconds rather than instant.
    setCreating(true);
    try {
      // No width is sent: the server starts every review at desktop, and the
      // reviewer switches width on the page itself, which captures that width on
      // demand. Choosing one here only ever picked which one was captured first.
      const res = await send<{ shareUrl: string; review: ReviewRow }>('/api/reviews', 'POST', {
        url: url.trim(),
        title,
        siteId,
      });
      setUrl('');
      setTitle('');
      await load();
      onCountChanged();
      // The link is the whole product of creating a review, so it is put in
      // front of you ready to copy rather than left to be found in the table.
      setShare({ url: res.shareUrl, captureError: res.review.capture_error });
    } catch (err) {
      toast(errorText(err));
    } finally {
      setCreating(false);
    }
  }

  async function addLabel(e: React.FormEvent) {
    e.preventDefault();
    try {
      await send('/api/review-labels', 'POST', { name: labelName, colour: labelColour });
      setLabelName('');
      await load();
    } catch (err) {
      toast(errorText(err));
    }
  }

  // Every review button. Grouped here rather than beside each one because there
  // are a dozen of them and they all end the same way — reload the panel,
  // refresh the count.
  async function reviewAction(act: string, r: ReviewRow, extra?: { cid?: number; to?: string }) {
    if (act === 'rvcopy') {
      await copyText(r.shareUrl, null, toast, 'Link');
      return;
    }
    if (act === 'rvopen') {
      window.open(r.shareUrl, '_blank', 'noopener');
      return;
    }
    if (act === 'rvcomments') {
      setOpenReviewId(openReviewId === r.id ? null : r.id);
      return;
    }
    // Building the workbook crops a screenshot per comment, so a busy review
    // takes a few seconds. Said out loud, because a button that does nothing
    // visible for four seconds reads as a broken one.
    if (act === 'rvexport') {
      toast('Building the export…', true);
      try {
        const res = await fetch('/api/review/' + encodeURIComponent(r.token) + '/feedback.xlsx');
        await downloadResponse(res, 'feedback.xlsx');
      } catch (e) {
        toast(errorText(e));
      }
      return;
    }
    try {
      if (act === 'rvstatus') {
        await send('/api/reviews/' + r.id, 'PATCH', { status: extra?.to });
        // The only other sign is a small pill changing colour mid-table.
        toast('Review ' + (extra?.to === 'open' ? 'reopened' : extra?.to) + '.', true);
      } else if (act === 'rvdelete') {
        const ok = await confirm({
          title: 'Delete this review?',
          body: 'The review and every comment on it go. This cannot be undone.',
          confirmLabel: 'Delete review',
          danger: true,
        });
        if (!ok) return;
        await api('/api/reviews/' + r.id, { method: 'DELETE' });
        if (openReviewId === r.id) setOpenReviewId(null);
      } else if (act === 'rvcstatus') {
        await send('/api/reviews/comments/' + extra?.cid + '/status', 'POST', { status: extra?.to });
        toast('Comment marked ' + extra?.to + '.', true);
      } else if (act === 'rvcdel') {
        const ok = await confirm({
          title: 'Delete this comment?',
          body: 'It goes for the reviewer too, along with any replies to it.',
          confirmLabel: 'Delete comment',
          danger: true,
        });
        if (!ok) return;
        await api('/api/reviews/comments/' + extra?.cid, { method: 'DELETE' });
      } else {
        return;
      }
      await load();
      onCountChanged();
    } catch (err) {
      toast(errorText(err));
      await load();
    }
  }

  async function deleteLabel(lid: number) {
    try {
      await api('/api/review-labels/' + lid, { method: 'DELETE' });
      await load();
    } catch (err) {
      toast(errorText(err));
    }
  }

  async function setReviewComments(on: boolean) {
    try {
      await send('/api/notify/settings', 'POST', { reviewComments: on });
      await load();
      // The same setting under Alerts already confirmed itself, so this copy
      // staying silent made one control behave two ways depending on where you
      // found it.
      toast(on ? 'New comments will be posted to your webhook.' : 'Comment alerts off.', true);
    } catch (err) {
      toast(errorText(err));
    }
  }

  async function setVerifyEmail(on: boolean) {
    try {
      await send('/api/review-settings', 'POST', { verifyEmail: on });
      await load();
      toast(
        on
          ? 'Reviewers will be emailed a code before they can comment.'
          : 'Reviewers can comment with any address they type.',
        true,
      );
    } catch (err) {
      toast(errorText(err));
    }
  }

  return (
    <>
      <p className="muted" style={{ margin: '0 0 14px', maxWidth: 820, fontSize: 13 }}>
        Share a page for comment. Whoever you send the link to can pin notes straight onto it without
        an account here — they type their name once. Pages that allow framing are reviewed live; the
        rest are captured as a full-page image.
      </p>

      <form className="add" id="rvForm" style={{ marginBottom: 16 }} onSubmit={createReview}>
        <input
          type="url"
          id="rvUrl"
          placeholder="https://example.com/page-to-review"
          required
          autoComplete="off"
          style={{ flex: '1 1 280px' }}
          value={url}
          onChange={(e) => setUrl(e.target.value)}
        />
        <input
          type="text"
          className="name"
          id="rvTitle"
          placeholder="Title (optional)"
          autoComplete="off"
          maxLength={140}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
        <label className="chk">
          Site
          <select id="rvSite" value={siteId} onChange={(e) => setSiteId(e.target.value)}>
            <option value="">— none —</option>
            {sites.map((s) => (
              <option value={s.id} key={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" disabled={creating}>
          {creating ? 'Capturing…' : '+ Create review'}
        </button>
      </form>

      <div id="rvNew">
        {share ? (
          <div
            style={{
              background: 'rgba(46,125,79,.08)',
              border: '1px solid rgba(46,125,79,.32)',
              borderRadius: 8,
              padding: '12px 14px',
              marginBottom: 16,
              maxWidth: 820,
            }}
          >
            <b>Send this link to whoever is reviewing.</b> Anyone who has it can comment — no account
            needed.
            {share.captureError ? (
              <div style={{ color: 'var(--warn)', marginTop: 6, fontSize: '12.5px' }}>
                The page could not be captured ({share.captureError}). The link works — opening the
                review captures the page again.
              </div>
            ) : null}
            <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
              <input
                type="text"
                id="rvShare"
                ref={shareRef}
                readOnly
                value={share.url}
                onClick={(e) => e.currentTarget.select()}
                style={{
                  flex: 1,
                  fontFamily: 'var(--font-mono)',
                  fontSize: '12.5px',
                }}
              />
              <button
                type="button"
                className="sm"
                id="rvShareCopy"
                onClick={() => copyText(share.url, shareRef.current, toast, 'Link')}
              >
                Copy
              </button>
            </div>
          </div>
        ) : null}
      </div>

      <table>
        <thead>
          <tr>
            <th>Review</th>
            <th>Status</th>
            <th>Comments</th>
            <th>
              Created
              <StampHint />
            </th>
            <th style={{ textAlign: 'right' }}>Actions</th>
          </tr>
        </thead>
        <tbody>
          {d.reviews.length ? (
            d.reviews.map((r) => (
              <ReviewTableRow
                key={r.id}
                r={r}
                open={openReviewId === r.id}
                onAction={reviewAction}
              />
            ))
          ) : (
            <tr>
              <td colSpan={5} className="empty">
                No reviews yet.
              </td>
            </tr>
          )}
        </tbody>
      </table>

      <ReviewNotifyChips
        on={(d.notify || {}).comments}
        configured={(d.notify || {}).configured}
        heading="Alert me about new comments"
        onSet={setReviewComments}
      />

      <ReviewVerifyChips
        on={!!(d.verify || {}).enabled}
        available={!!(d.verify || {}).available}
        onSet={setVerifyEmail}
      />

      {/* The tag vocabulary reviewers pick from. Global labels apply to every
          review; deleting one leaves comments already tagged with it untouched. */}
      <SectionHeading>Labels</SectionHeading>
      <div style={{ display: 'flex', gap: 7, flexWrap: 'wrap', alignItems: 'center', marginBottom: 10 }}>
        {d.labels.map((l) => (
          <span className="pill" style={{ background: l.colour, color: '#fff' }} key={l.id ?? l.name}>
            {l.name}{' '}
            <button
              title="Delete label"
              onClick={() => l.id != null && deleteLabel(l.id)}
              style={{
                background: 'none',
                border: 0,
                color: '#fff',
                cursor: 'pointer',
                font: 'inherit',
                padding: '0 0 0 3px',
              }}
            >
              ×
            </button>
          </span>
        ))}
      </div>
      <form className="add" id="rvLabelForm" onSubmit={addLabel}>
        <input
          type="text"
          className="name"
          id="rvLabelName"
          placeholder="New label"
          maxLength={40}
          required
          value={labelName}
          onChange={(e) => setLabelName(e.target.value)}
        />
        <input
          type="color"
          id="rvLabelColour"
          value={labelColour}
          onChange={(e) => setLabelColour(e.target.value)}
          style={{
            width: 44,
            height: 34,
            padding: 2,
            background: 'var(--panel2)',
            border: '1px solid var(--line)',
            borderRadius: 8,
          }}
        />
        <button type="submit" className="sm">
          + Add label
        </button>
      </form>
    </>
  );
}

/**
 * Whether a reviewer has to prove their address before they can comment. One
 * switch for the whole install, and it lives here because this is the panel you
 * are looking at when the question occurs to you.
 *
 * "Cannot be turned on" is drawn differently from "off". Without a mail server
 * there is nothing to send a code with, so the chips are disabled and say why —
 * a control that accepted a click and then quietly did nothing would be worse
 * than one that is missing.
 */
function ReviewVerifyChips({
  on,
  available,
  onSet,
}: {
  on: boolean;
  available: boolean;
  onSet: (on: boolean) => void;
}) {
  const chip = (val: boolean, label: string) => (
    <button
      type="button"
      className={'chip' + (on === val ? ' on' : '') + (available ? '' : ' opacity-50')}
      disabled={!available}
      onClick={() => onSet(val)}
    >
      {label}
    </button>
  );
  return (
    <>
      <SectionHeading>Confirm reviewers&rsquo; email addresses</SectionHeading>
      <div className="flex max-w-[820px] flex-wrap items-center gap-3">
        <div className="chips">
          {chip(true, 'Yes')}
          {chip(false, 'No')}
        </div>
        <span className="muted text-[12.5px]">
          {!available
            ? 'No mail server is set up, so there is nothing to send a code with — add one under Administration → Settings.'
            : on
              ? 'A reviewer is emailed a six-digit code and has to enter it before their first comment. Links already with a client keep working; the code is asked for when they next write.'
              : 'Reviewers comment under whatever address they type, and nothing checks that they can read it.'}
        </span>
      </div>
    </>
  );
}

type ActionFn = (act: string, r: ReviewRow, extra?: { cid?: number; to?: string }) => void;

function ReviewTableRow({
  r,
  open,
  onAction,
}: {
  r: ReviewRow;
  open: boolean;
  onAction: ActionFn;
}) {
  // No useZone() here any more: both dates in this row are <Stamp>s, and Stamp
  // subscribes to the UK/India switch itself. See the note in Stamp.tsx.
  const dead = r.state === 'closed';
  const mode =
    r.capture_mode === 'iframe' ? 'live in a frame' : 'image' + (r.frame_reason ? ' — framing blocked' : '');

  return (
    <>
      <tr>
        <td className="sname">
          {r.title}
          <div className="muted" style={{ fontSize: '11.5px', fontWeight: 400 }}>
            {r.site_name ? r.site_name + ' · ' : ''}
            {mode}
            <div style={{ wordBreak: 'break-all' }}>{r.url}</div>
          </div>
        </td>
        <td>
          <span className={'pill ' + (REVIEW_STATE_PILL[r.state] || 'never')}>
            {r.state.toUpperCase()}
          </span>
        </td>
        <td>
          {r.comment_count ? (
            <>
              <b>{r.open_count}</b> open of {r.comment_count}
              {r.reply_count > r.comment_count ? (
                <div className="muted" style={{ fontSize: '11.5px' }}>
                  +{r.reply_count - r.comment_count} replies
                </div>
              ) : null}
              {r.last_comment_at ? (
                <div className="muted" style={{ fontSize: '11.5px' }}>
                  last <Stamp iso={r.last_comment_at} />
                </div>
              ) : null}
            </>
          ) : (
            <span className="muted">none</span>
          )}
        </td>
        {/* The Stamp wraps the date alone, not the cell: "by Govind" below it is
            not part of what the hover explains, and a dotted rule under a name
            would say it was. */}
        <td className="muted">
          <Stamp iso={r.created_at} />
          {r.created_by ? <div style={{ fontSize: '11.5px' }}>by {r.created_by}</div> : null}
        </td>
        <td>
          <div className="acts">
            {dead ? null : (
              <button className="sm" onClick={() => onAction('rvcopy', r)}>
                🔗 Copy link
              </button>
            )}
            {dead ? null : (
              <button className="ghost sm" onClick={() => onAction('rvopen', r)}>
                Open
              </button>
            )}
            {/* The label stays put and the button lights up instead. Swapping
                it to "Hide comments" meant the control renamed itself under
                the pointer that had just pressed it, and a row of buttons
                where one changes width on click is a row that jumps. `.on` is
                the established selected state for a ghost button — see
                dashboard.css, which also gives it its own :hover so the
                highlight survives being pointed at. */}
            <button
              className={'ghost sm' + (open ? ' on' : '')}
              aria-expanded={open}
              onClick={() => onAction('rvcomments', r)}
            >
              Comments
            </button>
            {/* Only when there is something to export. Goes through the same
                downloadResponse() the audit report uses, rather than being a
                plain link: a link that 500s replaces the page with the error
                JSON, and dashboard.css styles `button.ghost` by element, so an
                <a> here would render as a bare underlined link among pills. */}
            {r.comment_count ? (
              <button className="ghost sm" onClick={() => onAction('rvexport', r)}>
                ⬇ Export
              </button>
            ) : null}
            {/* Pause and Close are gone from this row: it had seven controls
                competing for attention and those two were the least reached
                for. Resume and Reopen stay, and only appear on a review that
                is already in one of those states — a row paused before they
                went must not be stranded with no way back. Stopping a live
                review now means Delete, or letting its deadline pass. */}
            {r.state === 'paused' || r.state === 'closed' ? (
              <button className="ghost sm" onClick={() => onAction('rvstatus', r, { to: 'open' })}>
                {r.state === 'paused' ? 'Resume' : 'Reopen'}
              </button>
            ) : null}
            <button className="danger sm" onClick={() => onAction('rvdelete', r)}>
              Delete
            </button>
          </div>
        </td>
      </tr>
      {open ? (
        <tr>
          <td colSpan={5} className="muted">
            <ReviewComments r={r} onAction={onAction} />
          </td>
        </tr>
      ) : null}
    </>
  );
}

function ReviewComments({ r, onAction }: { r: ReviewRow; onAction: ActionFn }) {
  // `token` comes back with the detail so attached images can be addressed.
  // They are served from the guest route — the one that already exists and
  // already scopes a file to its review — rather than from a second copy of it
  // behind the session cookie. Nothing is revealed: this panel shows the share
  // link for the same review a row above.
  const [d, setD] = useState<{
    comments: ReviewComment[];
    labels: { name: string; colour: string }[];
    token?: string;
  } | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    api<{
      comments: ReviewComment[];
      labels: { name: string; colour: string }[];
      token?: string;
    }>('/api/reviews/' + r.id)
      .then(setD)
      .catch((e) => setError(errorText(e)));
  }, [r.id]);

  if (error) return <span className="muted">Could not load comments: {error}</span>;
  if (!d) return <span className="muted">Loading…</span>;

  const top = d.comments.filter((c) => !c.parentId);
  if (!top.length) return <span className="muted">No comments on this review yet.</span>;

  // Labels carry their own colour, as they do on the review page. Rendered flat
  // here they read as another button in a row full of them.
  const colourOf = (name: string) => {
    const hit = d.labels.find((l) => l.name === name);
    return hit ? hit.colour : 'var(--skip)';
  };

  const api0 = d.token ? '/api/review/' + encodeURIComponent(d.token) : null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '4px 0' }}>
      {top.map((c, i) => {
        const replies = d.comments.filter((x) => x.parentId === c.id);
        const done = c.status === 'resolved';
        return (
          <div
            key={c.id}
            style={{
              border: '1px solid var(--line)',
              borderRadius: 8,
              padding: '9px 11px',
              background: done ? 'var(--sunken)' : 'var(--panel)',
            }}
          >
            <div style={{ display: 'flex', gap: 8, alignItems: 'baseline', fontSize: '12.5px' }}>
              <b>
                #{i + 1} {c.author}
              </b>
              {/* A link rather than text: the point of collecting it is to reply
                  to the person, and a click is the whole of that. Absent on
                  comments left before the address was asked for. */}
              {c.email ? (
                <a
                  href={'mailto:' + c.email}
                  className="muted"
                  style={{ fontSize: '11.5px', wordBreak: 'break-all' }}
                  title={'Email ' + c.author}
                >
                  {c.email}
                </a>
              ) : null}
              {/* Only when it was proved. An absent tick is not a claim that the
                  address is wrong — it is what every comment looked like before
                  codes existed, and what they all look like with the switch off
                  — so marking the unproved ones would read as an accusation. */}
              {c.verified ? (
                <span
                  className="text-[11.5px]"
                  style={{ color: 'var(--ok)' }}
                  title="This reviewer entered a code sent to that address"
                >
                  ✓ confirmed
                </span>
              ) : null}
              {c.label ? (
                <span className="pill" style={{ background: colourOf(c.label), color: '#fff' }}>
                  {c.label}
                </span>
              ) : null}
              {/* Only when it is neither of the two ends. Active is what every
                  comment starts as and Resolved already has its own line below,
                  so saying either here would be a word on every row that
                  carries no information. */}
              {c.status !== 'active' && !done ? (
                <span className="muted">{c.status === 'in_review' ? 'in review' : 'in progress'}</span>
              ) : null}
              {c.assignee ? <span className="muted">→ {c.assignee}</span> : null}
              {c.device ? <span className="muted">on {c.device}</span> : null}
              {/* whiteSpace:nowrap because this header is a flex row that also
                  carries the author, the label pill and the device — a date is
                  ~75px wider than the "3h ago" it replaced, and without this it
                  is the item that wraps. */}
              <Stamp
                iso={c.createdAt}
                className="muted"
                style={{ marginLeft: 'auto', whiteSpace: 'nowrap' }}
              />
            </div>
            <div
              style={{ whiteSpace: 'pre-wrap', marginTop: 5, fontSize: 13, wordBreak: 'break-word' }}
            >
              {c.body}
            </div>
            {api0 ? <Thumbs api={api0} files={c.files} size={72} /> : null}
            {done && c.resolvedBy ? (
              <div
                className="muted"
                style={{ fontSize: '11.5px', marginTop: 4, color: 'var(--ok)' }}
              >
                ✓ Resolved by {c.resolvedBy}
              </div>
            ) : null}
            {replies.map((rep) => (
              <div
                key={rep.id}
                style={{
                  margin: '7px 0 0 12px',
                  paddingLeft: 9,
                  borderLeft: '2px solid var(--line)',
                  fontSize: '12.5px',
                }}
              >
                <b>{rep.author}</b>{' '}
                {rep.email ? (
                  <>
                    <a
                      href={'mailto:' + rep.email}
                      className="muted"
                      style={{ fontSize: '11.5px', wordBreak: 'break-all' }}
                      title={'Email ' + rep.author}
                    >
                      {rep.email}
                    </a>{' '}
                  </>
                ) : null}
                <Stamp iso={rep.createdAt} className="muted" />
                <div style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{rep.body}</div>
                {api0 ? <Thumbs api={api0} files={rep.files} size={56} /> : null}
              </div>
            ))}
            <div className="acts" style={{ marginTop: 8 }}>
              <button
                className="ghost sm"
                onClick={() =>
                  onAction('rvcstatus', r, { cid: c.id, to: done ? 'active' : 'resolved' })
                }
              >
                {done ? '↺ Reopen' : '✓ Resolve'}
              </button>
              <button className="danger sm" onClick={() => onAction('rvcdel', r, { cid: c.id })}>
                Delete
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
