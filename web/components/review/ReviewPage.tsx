'use client';

// The guest review page. The token in the query string is the whole credential;
// there is no account and no session here. Ported from public/review.html.
//
// The geometry is the delicate part and is unchanged: the page is laid out at
// the width it was captured at and scaled down to fit, the frame carries the
// *scaled* size so our scrollbar is the only one, and pins live in an unscaled
// overlay so a marker stays the same size however far the page is zoomed out.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ApiError, call, downloadResponse, errorText, post } from '@/lib/api';
import { useIdentityDialog } from './IdentityDialog';
import { PinPreview } from './PinPreview';
import { CommentSidebar } from './CommentSidebar';
import { CommentComposer } from './CommentComposer';
import { CommentThread } from './CommentThread';
import { placeCard } from './cardPlacement';
import { readPicked, toAttachments, type PendingFile } from './Attachments';
import { Icon } from '@/components/shell/Icons';
import { LightboxProvider } from '@/components/Lightbox';
import { DEVICE_ICONS } from './devices';
import { HOVER_DELAY_MS } from '@/components/Tooltip';
import { timeAgoReview } from '@/lib/format';
import type { PublicReview, ReviewComment, ReviewCommentStatus } from '@/types';

// The reviewer's name, asked once and kept locally. Not a login: it labels the
// comment so a thread reads like a conversation.
// The payload shape this build expects. Must match REVIEW_CONTRACT in
// server.js. The two halves are separate processes and this is compiled in at
// build time, so restarting the API without rebuilding here used to fail
// silently — the page fell back to whatever a now-missing field used to mean,
// which reads as a broken feature rather than a stale build.
const REVIEW_CONTRACT = 10;

// How long to wait for a capture before handing control back. Generous, because
// it is a real page load on a real site behind a one-at-a-time queue — but
// finite, because a spinner with no end looks exactly like a broken page.
const CAPTURE_WAIT_MS = 45000;

const NAME_KEY = 'siteTesterReviewerName';
const EMAIL_KEY = 'siteTesterReviewerEmail';
// Proof that this browser reads the address above — minted by the server when a
// code was entered correctly, and sent with every write. Not a credential for
// the review: the link in the address bar is still that. See lib/reviewers.js.
const TOKEN_KEY = 'siteTesterReviewerToken';
// Which mode the reviewer last used. Remembered for the same reason the name is:
// somebody who came to click through the site should not be put back on the
// capture by a reload.
const MODE_KEY = 'siteTesterReviewMode';

/** Who this browser is commenting as, and its proof — empty when unproved. */
interface Me {
  name: string;
  email: string;
  token: string;
}
interface Pending {
  xPct: number;
  yPx: number;
}
interface Toast {
  id: number;
  msg: string;
  bad: boolean;
}

// No DialogProvider any more. This page asked exactly one question through it —
// who is leaving the feedback — and that question grew a second step, a resend
// and a request in flight, so it moved to IdentityDialog. Leaving the provider
// mounted would mean a context nothing reads.
//
// LightboxProvider is here for the opposite reason: two things on this page are
// pictures too small to judge anything by — the screenshots a reviewer attaches
// to a comment, and the crop of the page under each pin — and both now open
// over the page rather than in a tab. The provider has to be above the comment
// list, which is where both of them live.
export function ReviewPage() {
  return (
    <LightboxProvider>
      <Review />
    </LightboxProvider>
  );
}

function Review() {
  const { askIdentity, identityDialog } = useIdentityDialog();

  const [token, setToken] = useState<string | null>(null);
  const [data, setData] = useState<PublicReview | null>(null);
  const [dead, setDead] = useState<string | null>(null);

  const [mode, setMode] = useState<'comment' | 'browse'>('comment');
  const [device, setDevice] = useState<string | null>(null);
  // Which page of the site is on screen. A review is the whole site: the
  // reviewer browses it, and switching to commenting has to stay where they got
  // to rather than snapping back to the page the link opened on. Set from the
  // frame itself, which is the only thing that knows — being cross-origin, this
  // page cannot read its location.
  const [page, setPage] = useState<string | null>(null);
  // Where the browse frame is told to start. Deliberately not `page`: the frame
  // reports every navigation it makes, and feeding that back into its own src
  // would reload the site under the reviewer on every click. This changes only
  // when browsing *begins*, so the frame is handed the page they were on and is
  // then left alone to navigate itself.
  const [browseFrom, setBrowseFrom] = useState<string | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  // The pin the pointer is resting on, once it has rested long enough. Separate
  // from `selected` because reading a comment and opening it are different
  // intentions: one is a glance on the way past, the other is a decision to
  // reply to it.
  const [hovered, setHovered] = useState<number | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  // The thread popover's reply box, and only that one. A `replyWhere` flag used
  // to sit beside it, because the list rendered a second box for the same
  // comment from the same state — two elements with one id. The list owns its
  // own box now (see CommentSidebar), so there is nothing left to disambiguate.
  const [replyTo, setReplyTo] = useState<number | null>(null);
  const [myName, setMyName] = useState('');
  const [myEmail, setMyEmail] = useState('');
  const [myToken, setMyToken] = useState('');
  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState(false);
  // The comment list floats over the page and starts closed. The page under
  // review is the point of this screen, and a column permanently taking a third
  // of the width — empty, on a review with no comments yet — was taking it from
  // the one thing the reviewer came to look at.
  const [sideOpen, setSideOpen] = useState(false);
  // Which statuses the reviewer is looking at. Owned here rather than in the
  // sidebar, because it is not only about the list: ticking Active is how you
  // clear the finished pins off the page, and the markers are drawn from here.
  //
  // Empty means every status, which is also the state it starts in. That is a
  // change from the three-option dropdown this replaced, whose default hid
  // resolved comments — with four statuses and a resolved pin now drawn in its
  // own colour, hiding a third of the feedback by default hides more than it
  // tidies.
  const [statusFilter, setStatusFilter] = useState<Set<string>>(new Set());
  // Which width is being captured right now, so the stage can say so rather
  // than showing an empty frame while a page loads on the server.
  // The capture in flight, if any — *which* page at *which* width, not merely
  // that something is happening. The page matters: a reviewer can walk on while
  // a capture is running, and a spinner shown for a request that was for some
  // other page is a spinner that never ends.
  const [shooting, setShooting] = useState<{ device: string; path: string } | null>(null);

  const [newBody, setNewBody] = useState('');
  const [newLabel, setNewLabel] = useState('');
  const [replyBody, setReplyBody] = useState('');
  // Who each box has named, as ids — the body carries the text, this carries
  // which person the text meant. Two lists for the same reason the file lists
  // are two: a reviewer can have the composer open on a new pin and a reply
  // box open on an old one.
  const [newMentions, setNewMentions] = useState<string[]>([]);
  const [replyMentions, setReplyMentions] = useState<string[]>([]);
  // Images chosen for the comment being written, and for the reply being
  // written. Two lists rather than one: a reviewer can have the composer open
  // on a new pin and a reply box open on an old one, and a picture belongs to
  // whichever box it was dropped into.
  const [newFiles, setNewFiles] = useState<PendingFile[]>([]);
  const [replyFiles, setReplyFiles] = useState<PendingFile[]>([]);
  // Why the last pick was refused. Shown in the composer rather than as a
  // toast, because it is about the box you are looking at and it has to stay on
  // screen while you choose a different file.
  const [attachError, setAttachError] = useState<string | null>(null);

  const [toasts, setToasts] = useState<Toast[]>([]);
  const toastId = useRef(0);

  // Measured from the stage, which is what the scale is a function of.
  const [stageSize, setStageSize] = useState({ w: 0, h: 0 });
  const stageRef = useRef<HTMLDivElement>(null);
  const pinsRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLDivElement>(null);
  const threadRef = useRef<HTMLDivElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const newBodyRef = useRef<HTMLTextAreaElement>(null);
  const replyBodyRef = useRef<HTMLTextAreaElement>(null);

  const API = token === null ? null : '/api/review/' + encodeURIComponent(token);

  const toast = useCallback((msg: string, bad = false) => {
    const id = ++toastId.current;
    setToasts((prev) => [...prev, { id, msg, bad }]);
    setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 4200);
  }, []);

  /* ---------------- Loading ---------------- */

  // The token, the remembered name and email, and the last mode only exist in
  // the browser, so they are read after mount rather than during render.
  useEffect(() => {
    setToken(new URLSearchParams(location.search).get('t') || '');
    setMyName(localStorage.getItem(NAME_KEY) || '');
    setMyEmail(localStorage.getItem(EMAIL_KEY) || '');
    setMyToken(localStorage.getItem(TOKEN_KEY) || '');
    if (localStorage.getItem(MODE_KEY) === 'browse') setMode('browse');
  }, []);

  // The browsed path, told to us by the script lib/siteproxy.js injects. Only
  // ever a path — the host in that frame is ours, not the site's — and only
  // from the frame we put there.
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      const body = e.data as { source?: string; path?: string } | null;
      if (!body || body.source !== 'site-tester-siteproxy') return;
      const frame = document.getElementById('browseFrame') as HTMLIFrameElement | null;
      if (!frame || e.source !== frame.contentWindow) return;
      const path = String(body.path || '');
      if (path.startsWith('/')) setPage(path);
    };
    addEventListener('message', onMessage);
    return () => removeEventListener('message', onMessage);
  }, []);

  // Ask the frame where it is, and wait for the answer. Used at the moment of
  // switching to commenting, because that is the moment the answer has to be
  // right: an announcement can still be in flight when the reviewer clicks —
  // measured, and it put them on the page before the one they were reading.
  // Resolves null quickly if there is nothing to ask, so the switch is never
  // held up by more than a blink.
  const askFrame = useCallback(
    () =>
      new Promise<string | null>((resolve) => {
        const frame = document.getElementById('browseFrame') as HTMLIFrameElement | null;
        const target = frame?.contentWindow;
        if (!target) return resolve(null);
        let timer = 0;
        const onMessage = (e: MessageEvent) => {
          const body = e.data as { source?: string; path?: string } | null;
          if (!body || body.source !== 'site-tester-siteproxy' || e.source !== target) return;
          if (typeof body.path !== 'string' || !body.path.startsWith('/')) return;
          removeEventListener('message', onMessage);
          clearTimeout(timer);
          resolve(body.path);
        };
        addEventListener('message', onMessage);
        timer = window.setTimeout(() => {
          removeEventListener('message', onMessage);
          resolve(null);
        }, 500);
        target.postMessage('site-tester-siteproxy:where', '*');
      }),
    []
  );

  // And ask on a timer as well, rather than only listen. The frame announces every navigation it
  // makes, but an announcement can be missed — measured — and the cost of
  // missing the last one is that commenting opens the wrong page. Asking is a
  // postMessage to a frame we put there, so it is cheap enough to do while
  // browsing and leaves the answer at most a second old.
  useEffect(() => {
    if (mode !== 'browse') return;
    const ask = () => {
      const frame = document.getElementById('browseFrame') as HTMLIFrameElement | null;
      frame?.contentWindow?.postMessage('site-tester-siteproxy:where', '*');
    };
    const t = setInterval(ask, 800);
    ask();
    return () => clearInterval(t);
  }, [mode]);

  // Drop the proof, keeping the name and address. The reviewer is still the
  // same person with the same details — they just have to show the code again,
  // and clearing the fields as well would make an expiry look like amnesia.
  const forget = useCallback(() => {
    setMyToken('');
    localStorage.removeItem(TOKEN_KEY);
  }, []);

  const load = useCallback(async () => {
    if (!API) return;
    if (!token) {
      setDead('This link is missing its review code.');
      return;
    }
    try {
      const fresh = await call<PublicReview>(
        API,
        myToken ? { headers: { 'X-Reviewer-Token': myToken } } : undefined
      );
      setData(fresh);
      // Replace the whole page with one sentence for a guest who followed a dead
      // link — they need to know that and nothing else.
      setDead(null);
      setDevice((cur) => cur ?? deviceForWidth(fresh, fresh.viewportW));
      setPage((cur) => cur ?? fresh.browsedPath ?? (fresh.entryPath || '/'));
      // The server did not recognise the token we sent, so it has expired or
      // been swept. Forgetting it here is what makes the next comment ask for a
      // code instead of being refused one — the reviewer meets the dialog rather
      // than an error about a token they have never heard of.
      if (myToken && fresh.requiresVerification && !fresh.verifiedEmail) forget();
    } catch (err) {
      const message = errorText(err);
      setDead(
        message === 'Review not found'
          ? 'This review link is not valid.'
          : message
      );
    }
  }, [API, token, myToken, forget]);

  useEffect(() => {
    if (token !== null) load();
  }, [token, load]);

  // Pick up other people's comments without a refresh. Paused while the tab is
  // in the background, and skipped mid-compose so a poll cannot wipe half-typed
  // text.
  useEffect(() => {
    const t = setInterval(() => {
      if (document.hidden || !data || pending || replyTo) return;
      load().catch(() => {});
    }, 20000);
    return () => clearInterval(t);
  }, [data, pending, replyTo, load]);

  /* ---------------- Bar actions ---------------- */

  // Copying the link is not a privilege: anybody looking at this page already
  // holds it. The button exists because reading it out of the address bar and
  // pasting it into an email is the tedious way to do the obvious thing.
  const share = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(location.href);
      toast('Review link copied.');
    } catch {
      toast('Could not copy — use the address bar.', true);
    }
  }, [toast]);

  // Switch width. A width nobody has asked for yet has no capture, and without
  // one there is no page height and so nothing to lay out — so the first switch
  // to it captures it. That happens once per width and is then kept, which is
  // what stops this being unbounded work: the list of widths is fixed at three.
  // Only sets the width. Capturing it, if it has never been captured, is left
  // to the effect below — because a width can also be un-ready on *arrival*,
  // and having one path for both means the spinner and the request cannot
  // disagree about which width is being fetched.
  const switchDevice = useCallback(
    (key: string) => {
      setPending(null);
      setSelected(null);
      setDevice(key);
      // Changing width reloads the browse frame. Point it at the page the
      // reviewer is on, not back at the start of the review.
      setBrowseFrom(page);
    },
    [page]
  );

  // Ask for the width on screen if it has no capture yet — on arrival or after
  // a switch. Tracked in a ref so a failure is not retried in a loop: a review
  // of a page that cannot be reached would otherwise hammer it forever.
  const askedFor = useRef(new Set<string>());
  // Pages that could not be captured. On-demand capture per page makes this a
  // real state rather than a rarity: a reviewer can browse to a basket, a
  // login-only page or something that 404s, and asking for it fails. Without
  // this the stage sits on a spinner forever, because "no capture" and "capture
  // in flight" look identical from here.
  const [failed, setFailed] = useState<string[]>([]);

  // Ask the server for one page at one width. Shared by the automatic ask below
  // and the button on the stage, so both go through exactly the same states.
  const requestCapture = useCallback(
    (at: string, width: string) => {
      if (!API) return;
      const key = width + '|' + at;
      askedFor.current.add(key);
      setFailed((prev) => prev.filter((k) => k !== key));
      setShooting({ device: width, path: at });
      // Bounded, because captures are taken one at a time on the server: with a
      // couple already in flight a reviewer can be third in the queue, and an
      // unbounded wait is indistinguishable from a hang. Abandoning it loses
      // nothing — the capture finishes on the server and the next poll picks it
      // up — but it does put the reviewer back in control.
      post(API + '/capture', { device: width, path: at }, { signal: AbortSignal.timeout(CAPTURE_WAIT_MS) })
        .then(() => load())
        .catch((err) => {
          setFailed((prev) => (prev.includes(key) ? prev : [...prev, key]));
          const slow = err instanceof DOMException && err.name === 'TimeoutError';
          toast(slow ? 'That page is taking a long time to capture.' : errorText(err), true);
        })
        .finally(() => setShooting((cur) => (cur && cur.path === at && cur.device === width ? null : cur)));
    },
    [API, load, toast]
  );

  useEffect(() => {
    // Only when commenting. Browsing needs no capture — it is the live site —
    // and capturing every page a reviewer merely passes through would be a
    // screenshot per click.
    if (!API || !data || !device || shooting || mode !== 'comment') return;
    const at = page || data.entryPath || '/';
    const key = device + '|' + at;
    const have = (data.captures || []).find((c) => c.device === device && c.path === at);
    // Asked once per page and width. A page that fails is not retried in a
    // loop — a review of something unreachable would hammer it forever — but
    // the stage offers a button, so the reviewer is never stuck with the memo.
    if (have?.ready || askedFor.current.has(key)) return;
    requestCapture(at, device);
  }, [API, data, device, page, mode, shooting, requestCapture]);

  // Back to the live site, on the page that could not be captured. Always
  // available: browsing is the surface that needs nothing from the server.
  const backToBrowsing = useCallback(() => {
    setBrowseFrom(page);
    setMode('browse');
    localStorage.setItem(MODE_KEY, 'browse');
  }, [page]);

  // Ask for the page on screen, whatever state it got into — never asked,
  // asked and refused, or asked and abandoned for being slow.
  const captureNow = useCallback(() => {
    if (!device) return;
    requestCapture(page || data?.entryPath || '/', device);
  }, [device, page, data, requestCapture]);

  /* ---------------- Geometry ---------------- */

  // The zoom is a function of the stage's size, so it has to be recomputed
  // whenever the stage changes size — and that is not only when the window
  // does. Collapsing the comment panel changes it too.
  //
  // Watched with a ResizeObserver rather than a window resize listener, because
  // a listener alone misses the first and most important measurement: the stage
  // does not exist while the review is still loading, so measuring on mount
  // reads nothing, and with nothing measured the scale falls back to 1 and a
  // 1440px capture is rendered at full size inside a narrower stage — the page
  // is not fitted at all until the window happens to be resized.
  //
  // `hasData` in the dependencies is what re-runs this once the stage has
  // actually been rendered; the observer handles every change after that.
  const hasData = !!data;
  useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const measure = () => setStageSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [dead, hasData]);

  // The capture on screen: this page at this width. Each has its own image and
  // its own height, so nothing here reads a single review-wide one.
  const onPage = page || data?.entryPath || '/';
  const current = data
    ? (data.captures || []).find((c) => c.device === device && c.path === onPage) || null
    : null;
  const chosen = data ? (data.devices || []).find((d) => d.key === device) || null : null;
  const width = chosen ? chosen.width : data ? data.viewportW : 0;

  // Comments are pinned on the captured image, never on a live frame. A live
  // frame has to be laid out at full page height for a pin's Y to mean
  // anything, and at that height the site's own fixed overlays cover the whole
  // page and eat every click — see the note in captureReview().
  //
  // So Browse and Comment show genuinely different surfaces, and pins exist
  // only on the one they were placed against.
  // Whether the capture the stage is waiting for is the one being taken. Both
  // halves matter: a request for another page must not hold this one on a
  // spinner, and neither must a request that has already finished.
  const capturingThis = !!shooting && shooting.device === device && shooting.path === onPage;
  const failedThis = failed.includes(device + '|' + onPage);

  const pinnable = mode === 'comment' && !!current && current.ready;
  const canPin = !!data && data.canComment && pinnable;

  // Every site browses through the proxy — a hostname of its own with the path
  // mirrored, see lib/siteproxy.js — including the ones that would allow being
  // framed directly.
  //
  // Framing the real site was the more faithful thing to show, and it cost the
  // feature that matters more: a directly framed page is cross-origin, so this
  // page cannot learn which page of the site the reviewer walked to, and none
  // of our script runs there to tell it. Switching to Comment then had no
  // choice but to fall back to the page the review opened on. Through the proxy
  // the frame reports its own navigation, so commenting lands where browsing
  // left off. One path for every site, and it is the well-tested one.
  const browsing = mode === 'browse';

  // The site's own hostname, built here rather than on the server: this is the
  // address the reviewer is actually on, and behind the front end's proxy the
  // API sees only its own internal one. The review's path is mirrored so a site
  // that routes in the browser sees the path it was built for.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- plain derivation
  const siteUrl = (() => {
    if (!data?.proxyKey || typeof location === 'undefined') return null;
    try {
      const target = new URL(data.url);
      // PROXY_BASE puts proxy hosts on a domain of their own, which is what a
      // deployment usually wants — one wildcard record covering nothing but
      // proxied sites. Unset, it is a subdomain of the address the reviewer is
      // already on, which needs no configuration.
      const host = data.proxyBase || location.host;
      const protocol = data.proxyProtocol || location.protocol;
      // Where browsing started, which is the page the reviewer was on when
      // they switched — so Comment → Browse comes back to it rather than to the
      // page the link opened on. Falls back to the review's own page.
      const from = browseFrom || data.entryPath || `${target.pathname}${target.search}`;
      return `${protocol}//${data.proxyKey}.${host}${from}`;
    } catch {
      return null;
    }
  })();

  // The same-domain proxy (PROXY_BASE=off) is told the page to open as `u`,
  // for the same reason: Comment → Browse, and a comment's "go to page", come
  // back to where the reviewer was instead of to the review's first page.
  const proxiedSrc = (() => {
    if (!data?.proxyUrl || !browseFrom) return data?.proxyUrl;
    try {
      return `${data.proxyUrl}?u=${encodeURIComponent(new URL(browseFrom, data.url).href)}`;
    } catch {
      return data.proxyUrl;
    }
  })();

  const browseSrc = siteUrl || proxiedSrc;

  // The framed document always has an origin of its own — the real site when
  // framed directly, the review's own hostname when proxied — so its scripts
  // can be trusted with their own storage without reaching anything of ours.
  const browseIsolated = !!siteUrl || !!data?.proxyIsolated;

  // Browsing is live, so at a fluid width the setting is a floor rather than a
  // column: the frame is handed the whole window and the site lays itself out to
  // it, which is what a visitor would get. Commenting cannot do that — its
  // surface is an image captured at an exact width — and the narrow settings
  // stay exact either way, since seeing the phone layout is the point of asking
  // for it.
  //
  // `fluid` is carried by the device rather than worked out from the list, so
  // that adding a width does not silently change what the others do: when this
  // read "the widest one", adding Wide took Desktop's own browsing window away
  // from it. See DEVICES in lib/reviews.js.
  const fluid = !!chosen?.fluid;
  const frameWidth = browsing && fluid ? Math.max(width, stageSize.w - 2) : width;

  // Fit the width into the space available, never magnifying past 1:1. The -2
  // leaves room for the frame's own border so fitting does not itself produce a
  // horizontal scrollbar.
  //
  // Magnifying is what the Wide setting exists to avoid. A capture stretched
  // past the pixels it has is a soft picture of the page, and softening the
  // thing a reviewer is being asked to sign off is not a fair trade for filling
  // their window — so filling it is done by capturing 1920 rather than by
  // blowing up 1440.
  const scale = frameWidth && stageSize.w ? Math.min(1, (stageSize.w - 2) / frameWidth) : 1;

  // Commenting lays the whole page out, so our scrollbar is the only one and a
  // pin's Y is simply its offset down the document. Browsing does the opposite:
  // the frame is only as tall as the window and scrolls itself, which is what
  // makes the site's own fixed headers and modals behave — and be dismissible.
  const height =
    !browsing && current?.pageHeight
      ? current.pageHeight
      : Math.max(1, Math.round((stageSize.h - 2) / scale));

  const topLevel = data ? data.comments.filter((c) => !c.parentId) : [];
  const repliesTo = (id: number) => (data ? data.comments.filter((c) => c.parentId === id) : []);
  // Numbered across the whole review, not per width, so a comment keeps the same
  // number wherever it is referred to.
  const numberOf = (c: ReviewComment) => topLevel.indexOf(c) + 1;

  // Only the pins placed on the page and width on screen. A pin is a position
  // on one rendering of one page: the phone layout is a different rendering, and
  // the checkout is a different page — a pin from either has no meaningful place
  // here. The comment is still in the list, tagged with where it was left.
  const pinsForDevice = topLevel.filter(
    (c) =>
      c.xPct !== null &&
      c.yPx !== null &&
      (c.device || 'desktop') === device &&
      (c.path || data?.entryPath || '/') === onPage
  );

  /* ---------------- Floating card placement ----------------
     Put a card beside its pin without letting it leave the screen. Cards sit in
     the pin layer, which is as tall as the whole page, so "on screen" means
     inside the part of the stage currently scrolled into view — a card placed
     naively next to a pin near the right edge or the bottom of a long page would
     otherwise open somewhere the reviewer cannot see or reach.

     Shared by the new-comment composer and the thread popover, which have the
     same problem and had better solve it the same way.

     Runs from a layout effect because it needs the card's real size, which only
     exists once it is in the document. */
  /* ---------------- Floating card placement ----------------
     Both cards are placed by the same rules, and those rules now live in
     cardPlacement.ts because the Compare pane places the same two cards over a
     page of its own. What is particular to this screen is the panel they have
     to clear, which is the one argument filled in here. */
  const placeAgainst = useCallback(
    (card: HTMLElement | null, at: { xPct: number; yPx: number } | null) =>
      placeCard(card, at, {
        layer: pinsRef.current,
        stage: stageRef.current,
        scale,
        // Not in the document at all while the panel is shut, which reads as
        // nothing being in the way — which is the truth.
        blockedBy: document.getElementById('side'),
      }),
    // sideOpen because the panel is what `blockedBy` measures: opening or
    // closing it changes where a card belongs, and without this the card stays
    // where it was put and ends up under a panel that has just appeared.
    [scale, sideOpen]
  );

  useLayoutEffect(() => {
    placeAgainst(composerRef.current, pending);
  }, [pending, placeAgainst, stageSize]);

  // The open thread, anchored to the pin it belongs to.
  const openThread = selected === null ? null : topLevel.find((c) => c.id === selected) || null;
  const threadAt =
    openThread && openThread.xPct !== null && openThread.yPx !== null
      ? { xPct: openThread.xPct, yPx: openThread.yPx }
      : null;

  useLayoutEffect(() => {
    placeAgainst(threadRef.current, threadAt);
    // replyTo is a dependency because opening the reply box makes the card
    // taller, which can push it off the bottom of the view.
  }, [threadAt, placeAgainst, stageSize, replyTo, openThread?.body]);

  /* ---------------- Hovering a pin ----------------
     Rest the pointer on a marker and the comment shows itself, so a page of
     pins can be read by running down it rather than by opening each one. The
     card is PinPreview; everything here decides when it is up. */

  // Hover is a pointer idea, and a touch screen does not have one — it
  // synthesises mouseenter on tap. Without this the tap that opens a thread
  // would start a preview at the same moment, and the finger that could dismiss
  // it is the one that caused it.
  const [canHover, setCanHover] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia('(hover: hover) and (pointer: fine)');
    const read = () => setCanHover(mq.matches);
    read();
    // A laptop with a touchscreen, or a tablet that has just been docked, can
    // change its answer while the page is open.
    mq.addEventListener('change', read);
    return () => mq.removeEventListener('change', read);
  }, []);

  const cancelHover = useCallback(() => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
    hoverTimer.current = null;
  }, []);

  // The same dwell the tooltip uses. A preview that appeared instantly would
  // fire on every pin the pointer crossed on its way somewhere else.
  const startHover = useCallback(
    (id: number) => {
      cancelHover();
      hoverTimer.current = setTimeout(() => setHovered(id), HOVER_DELAY_MS);
    },
    [cancelHover]
  );

  const endHover = useCallback(() => {
    cancelHover();
    setHovered(null);
  }, [cancelHover]);

  // A timer outliving the page would call setState on nothing.
  useEffect(() => cancelHover, [cancelHover]);

  // The pin under the pointer — but only while showing it still makes sense.
  // Resolved by lookup rather than held as an object, so a preview whose pin has
  // gone (the width was switched, the reviewer walked to another page, the
  // comment was deleted) goes with it instead of hanging over a pin that is no
  // longer there.
  //
  // Suppressed while the composer is open, because a card appearing over the
  // box you are typing into is never what you asked for; and while this pin's
  // own thread is open, because the preview would be a smaller copy of the card
  // already on top of it.
  const hoverPin =
    hovered === null || pending !== null || hovered === selected
      ? null
      : pinsForDevice.find((c) => c.id === hovered) || null;
  const previewAt =
    hoverPin && hoverPin.xPct !== null && hoverPin.yPx !== null
      ? { xPct: hoverPin.xPct, yPx: hoverPin.yPx }
      : null;

  useLayoutEffect(() => {
    placeAgainst(previewRef.current, previewAt);
    // hoverPin?.body for the same reason the thread watches its own: the card's
    // height decides whether it has to be flipped up to stay on screen.
  }, [previewAt, placeAgainst, stageSize, hoverPin?.body]);

  // The composer is where the reviewer is about to type.
  useEffect(() => {
    if (pending) newBodyRef.current?.focus();
  }, [pending]);

  useEffect(() => {
    if (replyTo != null) replyBodyRef.current?.focus();
  }, [replyTo]);

  // Pictures belong to the box they were chosen in, so closing it drops them.
  // Done here rather than in each of the handlers that can close a box —
  // Cancel, Escape, clicking another pin, saving — because missing one of those
  // means an image silently attaching itself to the next comment written.
  useEffect(() => {
    if (!pending) {
      setNewFiles([]);
      setAttachError(null);
    }
  }, [pending]);

  useEffect(() => {
    if (replyTo === null) {
      setReplyFiles([]);
      setAttachError(null);
    }
  }, [replyTo]);

  /* ---------------- Identity ---------------- */

  // Whether a code is going to be asked for. Read off the review rather than
  // assumed, because it is one switch for the whole install and it can be turned
  // off under a reviewer who already has the page open.
  const mustVerify = !!data?.requiresVerification;

  // Open the dialog and return what it collected, or null if it was dismissed.
  // Everything it needs to decide between "two boxes and Continue" and the whole
  // code flow is handed to it here — it asks the server for nothing it was not
  // given.
  const askWhoIAm = async (opts?: { title?: string; body?: string; confirmLabel?: string }) => {
    if (!API) return null;
    const got = await askIdentity({
      api: API,
      reviewTitle: data?.title,
      name: myName,
      email: myEmail,
      requiresVerification: mustVerify,
      // Only counts as proved while we still hold the token for it — otherwise
      // a swept session would let the dialog wave through an address the server
      // is about to refuse.
      verifiedEmail: myToken && myEmail ? myEmail.toLowerCase() : null,
      ...opts,
    });
    if (!got) return null;
    return remember(got.name, got.email, got.token);
  };

  // Asked for on the first thing the reviewer tries to do, rather than as a gate
  // on the page: somebody who only wants to read the feedback should not have to
  // introduce themselves first.
  //
  // Returns what was collected rather than a yes/no, and callers use what comes
  // back rather than reading `myName`. With window.prompt() this was synchronous
  // and read as though setMyName() had already taken effect — but the state does
  // not change until the next render, so the first action a reviewer took after
  // introducing themselves was sent with an empty authorName. What it collected
  // was right; what it attributed the click to was nobody.
  //
  // Asks again if *anything* is missing, not just the name: reviewers who were
  // here before the email was collected have a remembered name and no address,
  // and — now — a reviewer with both but no proof of the address still has to
  // show one. Short-circuiting on any one of the three would send every comment
  // they leave to a rejection they could do nothing about.
  const ensureIdentity = async (): Promise<Me | null> => {
    if (myName && myEmail && (!mustVerify || myToken)) {
      return { name: myName, email: myEmail, token: myToken };
    }
    return askWhoIAm();
  };

  // One place that writes all three, so they cannot half-update — a name saved
  // without its email would put the reviewer back in the state the paragraph
  // above describes, and a token saved against the wrong address is worse.
  //
  // A null token means "nothing new", which is either verification being off or
  // the reviewer keeping the address they had already proved. Changing to an
  // address that was *not* proved always comes back with a fresh token, so there
  // is no path here that leaves an old token attached to a new email.
  const remember = (name: string, email: string, token: string | null): Me => {
    setMyName(name);
    setMyEmail(email);
    localStorage.setItem(NAME_KEY, name);
    localStorage.setItem(EMAIL_KEY, email);
    if (token) {
      setMyToken(token);
      localStorage.setItem(TOKEN_KEY, token);
    }
    return { name, email, token: token || myToken };
  };

  /**
   * Did this write fail because the address has not been proved? The server says
   * so with a flag rather than only a message, so the page can reopen the dialog
   * instead of showing a toast the reviewer cannot act on — and the text they
   * had typed is still in the composer when they come back.
   *
   * @returns true if it was handled, so the caller does not also toast it.
   */
  const handledVerification = async (err: unknown): Promise<boolean> => {
    const needs =
      err instanceof ApiError && !!(err.data as { needsVerification?: boolean }).needsVerification;
    if (!needs) return false;
    // Whatever we were holding, the server does not accept it — so it goes
    // before the dialog opens, or the dialog would see a verified address and
    // wave the reviewer straight back into the same refusal.
    forget();
    await askWhoIAm({
      title: 'Confirm your email to continue',
      body: 'Your last confirmation has run out. Enter the code we send you and your comment will go through — nothing you have typed is lost.',
    });
    return true;
  };

  /* ---------------- Actions ---------------- */

  // Every guest write says who is making it. A header rather than a body field,
  // so the two endpoints that write — leaving a comment and resolving one — say
  // it the same way, and neither can forget to.
  //
  // `me` and not `myToken`: a reviewer who has only just entered their code is
  // acting on what the dialog returned, and the state behind it does not change
  // until the next render. Reading the state here is the bug the comment above
  // ensureIdentity describes, one field along.
  const asReviewer = (me: Me) =>
    me.token ? { headers: { 'X-Reviewer-Token': me.token } } : undefined;

  // One handler for both boxes. The checks are identical — they are the
  // server's numbers, applied early so a reviewer is not made to wait for an
  // upload that was always going to be refused — and only the list the
  // pictures land in differs.
  async function pickInto(
    picked: File[],
    current: PendingFile[],
    set: (next: PendingFile[]) => void
  ) {
    if (!picked.length) return;
    try {
      const { items, error } = await readPicked(picked, current, data?.upload);
      setAttachError(error);
      if (items.length) set([...current, ...items]);
    } catch {
      setAttachError('That file could not be read.');
    }
  }

  async function saveComment() {
    if (!API || !pending) return;
    if (!newBody.trim()) {
      toast('Write something first.', true);
      return;
    }
    const me = await ensureIdentity();
    if (!me) return;
    setSaving(true);
    try {
      await post(
        API + '/comments',
        {
          authorName: me.name,
          authorEmail: me.email,
          body: newBody,
          label: newLabel,
          xPct: pending.xPct,
          yPx: pending.yPx,
          device,
          path: onPage,
          // The reviewer's own window, which only the browser knows. Sent with
          // the comment so "it looks wrong" comes with the size it looked wrong
          // at — see describeEnv in lib/reviews.js for what is made of it. The
          // browser and OS are read from the request's own header rather than
          // sent from here, because a field the page fills in is a field the
          // page can be wrong about.
          screenW: window.innerWidth,
          screenH: window.innerHeight,
          mentions: stillNamed(newBody, newMentions),
          attachments: toAttachments(newFiles),
        },
        asReviewer(me)
      );
      setPending(null);
      setNewBody('');
      setNewLabel('');
      setNewFiles([]);
      setNewMentions([]);
      setAttachError(null);
      await load();
      toast('Comment added.');
    } catch (err) {
      // The pin and the text stay put on a verification failure, so the reviewer
      // comes back from the dialog to the comment they were writing and presses
      // the button again.
      if (!(await handledVerification(err))) toast(errorText(err), true);
    } finally {
      setSaving(false);
    }
  }

  // Posts a reply and says whether it stuck, so whichever box sent it can clear
  // itself — and, just as importantly, keep what was typed when it did not. The
  // text and the pictures come in as arguments rather than being read off this
  // component's state: the thread popover and the list each own their own box,
  // and this is the one thing they both have to do with it.
  async function saveReply(id: number, body: string, files: PendingFile[], mentions: string[] = []) {
    if (!API) return false;
    if (!body.trim()) {
      toast('Write something first.', true);
      return false;
    }
    const me = await ensureIdentity();
    if (!me) return false;
    setSaving(true);
    try {
      await post(
        API + '/comments',
        {
          authorName: me.name,
          authorEmail: me.email,
          body,
          parentId: id,
          mentions,
          attachments: toAttachments(files),
        },
        asReviewer(me)
      );
      await load();
      return true;
    } catch (err) {
      if (!(await handledVerification(err))) toast(errorText(err), true);
      return false;
    } finally {
      setSaving(false);
    }
  }

  // The thread popover's own box, which is still this component's state.
  // Only the ids still named in the text are sent. Picking somebody and then
  // deleting the words is a change of mind, and it must not still email them.
  const stillNamed = (body: string, ids: string[]) =>
    ids.filter((id) => {
      const person = (data?.people || []).find((p) => p.id === id);
      return !!person && body.includes('@' + person.name);
    });

  async function saveThreadReply(id: number) {
    if (!(await saveReply(id, replyBody, replyFiles, stillNamed(replyBody, replyMentions)))) return;
    setReplyTo(null);
    setReplyBody('');
    setReplyFiles([]);
    setReplyMentions([]);
    setAttachError(null);
  }

  async function setStatus(id: number, to: ReviewCommentStatus) {
    if (!API) return false;
    const me = await ensureIdentity();
    if (!me) return false;
    try {
      await post(
        API + '/comments/' + id + '/status',
        { status: to, authorName: me.name },
        asReviewer(me)
      );
      await load();
      return true;
    } catch (err) {
      if (!(await handledVerification(err))) toast(errorText(err), true);
      return false;
    }
  }

  // Tagging a comment after it was written. Open to whoever holds the link, like
  // resolving is — a label picked in the two seconds before pressing Comment is
  // a label chosen at the worst possible moment, and being able to fix it later
  // is the point.
  async function setLabel(id: number, to: string | null) {
    if (!API) return false;
    const me = await ensureIdentity();
    if (!me) return false;
    try {
      await post(API + '/comments/' + id + '/label', { label: to || '' }, asReviewer(me));
      await load();
      return true;
    } catch (err) {
      if (!(await handledVerification(err))) toast(errorText(err), true);
      return false;
    }
  }

  // Adding to the review's vocabulary, then tagging this comment with what came
  // back. Two calls rather than one endpoint that does both: creating a label
  // changes the whole site's list and tagging changes one comment, and a
  // reviewer who is refused the first should not silently get neither.
  //
  // The reply carries the label whether it was created or already existed —
  // somebody typing a name that is already there means to use it, not to be
  // told off — so both cases end with the comment tagged.
  async function createLabel(id: number, name: string, colour: string) {
    if (!API) return false;
    try {
      const made = await post<{ label: { name: string } }>(API + '/labels', { name, colour });
      await load();
      return await setLabel(id, made.label.name);
    } catch (err) {
      toast(errorText(err), true);
      return false;
    }
  }

  // The whole review as a workbook. Slow enough to say so — it crops a
  // screenshot per comment — so the button names its own state rather than
  // sitting inert for several seconds.
  async function exportFeedback() {
    if (!API) return;
    setExporting(true);
    try {
      const res = await fetch(API + '/feedback.xlsx');
      await downloadResponse(res, 'feedback.xlsx');
    } catch (err) {
      toast(errorText(err), true);
    } finally {
      setExporting(false);
    }
  }

  // Handing it to somebody. Staff only, and refused by the server as well — the
  // control is not even drawn for a guest, because the roster it would choose
  // from arrives empty for them.
  async function setAssignee(id: number, to: string | null) {
    if (!API) return false;
    try {
      await post(API + '/comments/' + id + '/assign', { assignee: to || '' });
      await load();
      return true;
    } catch (err) {
      toast(errorText(err), true);
      return false;
    }
  }

  // The two keys anybody writing in a box expects to work. Nothing else is
  // bound: the reviewer is typing prose, and a page that swallows letters as
  // shortcuts is worse than one with none.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (pending) setPending(null);
        else if (replyTo != null) setReplyTo(null);
        return;
      }
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        if (pending) {
          e.preventDefault();
          saveComment();
        } else if (replyTo != null) {
          e.preventDefault();
          saveThreadReply(replyTo);
        }
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  /* ---------------- Placing a pin ---------------- */

  async function onStageClick(e: React.MouseEvent) {
    if (mode !== 'comment' || !canPin) return;
    const box = pinsRef.current?.getBoundingClientRect();
    if (!box) return;
    // Worked out before the name is asked for, not after. The click lands on the
    // unscaled overlay, so both coordinates are divided back out of the current
    // zoom to reach page coordinates — and measuring the overlay again on the
    // other side of a dialog would measure it with the page's scrollbar
    // suppressed, which can move the stage sideways. The pin belongs where the
    // pointer was.
    const spot = {
      xPct: Math.min(1, Math.max(0, (e.clientX - box.left) / box.width)),
      yPx: Math.max(0, Math.round((e.clientY - box.top) / scale)),
    };
    if (!(await ensureIdentity())) return;
    setPending(spot);
    setSelected(null);
    setNewBody('');
    setNewLabel('');
    setNewMentions([]);
  }

  /* ---------------- Render ---------------- */

  if (dead) {
    return (
      <>
        <div className="bar">
          <div>
            <h1 id="title">Review unavailable</h1>
            <div className="meta" id="meta" />
          </div>
        </div>
        <main id="main">
          <div className="full">
            <div>
              <h2 style={{ margin: '0 0 8px', color: 'var(--text)' }}>Nothing to review</h2>
              <p style={{ margin: 0 }}>{dead}</p>
            </div>
          </div>
        </main>
      </>
    );
  }

  if (!data) {
    return (
      <div className="bar">
        <div>
          <h1 id="title">Loading…</h1>
          <div className="meta" id="meta" />
        </div>
      </div>
    );
  }

  // Of the width on screen, since each is captured separately.
  const captured = current?.capturedAt ? ' · captured ' + timeAgoReview(current.capturedAt) : '';

  const colourFor = (name: string) => {
    const hit = data.labels.find((l) => l.name === name);
    return hit ? hit.colour : '#6e5c79';
  };

  const pendingNumber = topLevel.length + 1;

  return (
    <>
      {/* The two halves are separate processes. If the API has moved on from
          what this build understands, say so plainly — the alternative is a
          page that silently loses a feature and looks broken. */}
      {data.contract !== undefined && data.contract !== REVIEW_CONTRACT ? (
        <div className="skew" role="alert">
          This page was built for a different version of the API (page{' '}
          {REVIEW_CONTRACT}, API {data.contract}). Some things will not work
          until the front end is rebuilt and restarted: <code>npm run build &amp;&amp; npm start</code>
        </div>
      ) : null}

      <main id="main">
        <div
          className={'stage' + (mode === 'comment' && canPin ? ' commenting' : '')}
          id="stage"
          ref={stageRef}
        >
          <div
            className="frame"
            id="frame"
            style={{
              width: Math.round(frameWidth * scale) + 'px',
              height: Math.round(height * scale) + 'px',
            }}
          >
            <div
              className="canvas"
              id="canvas"
              style={{
                transform: 'scale(' + scale + ')',
                width: frameWidth + 'px',
                height: height + 'px',
              }}
            >
              {browsing ? (
                // Browsing comes first, and asks nothing of the capture. It
                // used to be the last branch, reached only once `current` was
                // ready — so walking to a page nobody had captured yet made
                // `current` null and *unmounted the live frame mid-browse*.
                // The frame vanished, and with it any chance of knowing which
                // page the reviewer had reached. That is what turned into
                // "commenting jumps back to the home page".
                //
                // The live site, only as tall as the window and scrolling
                // itself.
                //
                // No allow-top-navigation in the sandbox list, so a site that
                // tries to break out of frames cannot take the reviewer's tab
                // with it. The rest is granted because a page stripped of
                // scripts, forms and storage is not the page anyone is being
                // asked to sign off.
                <iframe
                  id="browseFrame"
                  // Keyed by the width and by where browsing *started* — never
                  // by the fluid width or by the path the frame reports.
                  // Resizing the window must resize the frame, and the site
                  // navigating itself must not reload it.
                  key={'browse|' + width + '|' + (browseFrom || '')}
                  src={browseSrc}
                  width={frameWidth}
                  height={height}
                  scrolling="auto"
                  referrerPolicy="no-referrer"
                  // allow-same-origin is what lets the site's own scripts use
                  // storage and cookies — carts, currency pickers, consent
                  // banners all need it. Granted only when the document is on
                  // an origin of its own, never when it would share this app's:
                  // the reviewed site's JavaScript would then be able to call
                  // this API with a signed-in admin's session.
                  sandbox={
                    (browseIsolated ? 'allow-same-origin ' : '') +
                    'allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads'
                  }
                />
              ) : capturingThis ? (
                // A capture really is in flight, for *this* page at *this*
                // width. Saying so beats an empty frame, because the wait is a
                // real page load on the server — and the way out is offered
                // here too, because the reviewer should never be held by a
                // queue they cannot see. Abandoning it loses nothing: the
                // capture finishes anyway and the next poll finds it.
                <div className="capturing">
                  <span className="spinner" aria-hidden="true" />
                  <span>
                    Capturing {onPage === (data.entryPath || '/') ? 'this page' : onPage} at the{' '}
                    {device} width…
                  </span>
                  <button type="button" className="ghost" onClick={() => backToBrowsing()}>
                    Back to browsing
                  </button>
                </div>
              ) : !current?.ready ? (
                // No image, and nothing on its way to get one. Refused, given
                // up on for being slow, or asked for a page the reviewer has
                // since walked away from — the reason does not change what the
                // reviewer needs, which is to be told plainly and handed the
                // two things they might want. A spinner here would be a lie,
                // and it is the lie that made this look like a hang.
                <div className="capturing">
                  <span>
                    {failedThis
                      ? 'This page could not be captured, so there is nothing to pin a comment to.'
                      : 'This page has not been captured yet.'}
                  </span>
                  <button type="button" className="ghost" onClick={() => captureNow()}>
                    {failedThis ? 'Try again' : 'Capture this page'}
                  </button>
                  <button type="button" className="ghost" onClick={() => backToBrowsing()}>
                    Back to browsing
                  </button>
                </div>
              ) : (
                // The captured page — the surface comments are pinned on. One
                // image per page and width; see GET /api/review/:token/shot.
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  key={current.device + '|' + current.path}
                  src={
                    API +
                    '/shot?device=' + encodeURIComponent(current.device) +
                    '&path=' + encodeURIComponent(current.path)
                  }
                  alt={data.title}
                />
              )}
            </div>

            <div
              className={'pins' + (mode === 'browse' || !pinnable ? ' browsing' : '')}
              id="pins"
              ref={pinsRef}
              onClick={onStageClick}
            >
              {pinnable
                ? pinsForDevice
                    .filter((c) => !statusFilter.size || statusFilter.has(c.status))
                    .map((c) => {
                      // A pin past the bottom of the page means the page got
                      // shorter since the comment was left. Flagged rather than
                      // hidden: it is still real feedback, and "this moved" is
                      // information.
                      const stale = !!current?.pageHeight && (c.yPx as number) > current.pageHeight;
                      return (
                        <button
                          type="button"
                          key={c.id}
                          // Carried for the same reason the sidebar card does:
                          // it is what lets a pin and its comment be found and
                          // paired from outside this component.
                          data-cid={c.id}
                          className={
                            'pin' +
                            (c.status === 'resolved' ? ' resolved' : '') +
                            (stale ? ' stale' : '') +
                            (selected === c.id ? ' on' : '')
                          }
                          // No `data-tip`. This pin used to draw the shared
                          // tooltip, which is one line of text and so could only
                          // say the author's name; PinPreview below says the
                          // same thing and then the comment, which is what
                          // hovering a pin was always being asked. The stale
                          // note it also carried is on the card now.
                          //
                          // aria-label stays: it is this button's whole
                          // accessible name — the number inside it is not part
                          // of that — and the card is aria-hidden, so this is
                          // still the only thing a screen reader is told.
                          aria-label={
                            'Comment ' + numberOf(c) + ' by ' + c.author +
                            (stale ? ' — this pin is past the end of the page now' : '')
                          }
                          style={{
                            left: (c.xPct as number) * 100 + '%',
                            top: Math.round((c.yPx as number) * scale) + 'px',
                          }}
                          onMouseEnter={() => {
                            if (canHover) startHover(c.id);
                          }}
                          onMouseLeave={endHover}
                          onClick={(e) => {
                            e.stopPropagation();
                            // The thread is the fuller answer to the question
                            // the preview was answering, so it takes over rather
                            // than appearing underneath it. Clearing `hovered`
                            // also stops the preview springing back the moment a
                            // second click closes the thread — the pointer has
                            // not moved, but the reviewer has said they are done
                            // with this pin.
                            endHover();
                            // Opens the thread as a popover on the pin rather
                            // than sending the reviewer to a list somewhere
                            // else: the comment is about *this* spot, and it
                            // reads best next to it. Clicking the same pin again
                            // closes it. If the list happens to be open, it
                            // scrolls to match.
                            const same = selected === c.id;
                            setSelected(same ? null : c.id);
                            setReplyTo(null);
                            setPending(null);
                            if (!same && sideOpen) {
                              requestAnimationFrame(() =>
                                document
                                  .querySelector('.cmt[data-cid="' + c.id + '"]')
                                  ?.scrollIntoView({ block: 'nearest' })
                              );
                            }
                          }}
                        >
                          <span>{numberOf(c)}</span>
                        </button>
                      );
                    })
                : null}

              {pending ? (
                <>
                  <button
                    type="button"
                    className="pin pending"
                    tabIndex={-1}
                    aria-hidden="true"
                    style={{
                      left: pending.xPct * 100 + '%',
                      top: Math.round(pending.yPx * scale) + 'px',
                    }}
                  >
                    <span>{pendingNumber}</span>
                  </button>
                  <CommentComposer
                    ref={composerRef}
                    number={pendingNumber}
                    body={newBody}
                    onBody={setNewBody}
                    mentions={newMentions}
                    onMentions={setNewMentions}
                    people={data.people || []}
                    labels={data.labels}
                    label={newLabel}
                    onLabel={setNewLabel}
                    files={newFiles}
                    onPick={(picked) => pickInto(picked, newFiles, setNewFiles)}
                    onRemove={(key) => setNewFiles((all) => all.filter((f) => f.key !== key))}
                    attachError={attachError}
                    maxFiles={data.upload?.maxFiles ?? 3}
                    saving={saving}
                    onCancel={() => setPending(null)}
                    onSave={saveComment}
                  />
                </>
              ) : null}

              {/* The thread, on its pin. Only when that pin is on screen at
                  this width — a comment left on the phone layout has no
                  position on the desktop one, so its thread is read from the
                  list instead. */}
              {pinnable && openThread && threadAt && pinsForDevice.includes(openThread) && !pending ? (
                <CommentThread
                  ref={threadRef}
                  comment={openThread}
                  number={numberOf(openThread)}
                  replies={repliesTo(openThread.id)}
                  api={API as string}
                  colour={openThread.label ? colourFor(openThread.label) : null}
                  canComment={data.canComment}
                  people={data.people || []}
                  replying={replyTo === openThread.id}
                  onReplyOpen={async () => {
                    if (!(await ensureIdentity())) return;
                    setReplyTo(openThread.id);
                  }}
                  onReplyCancel={() => setReplyTo(null)}
                  replyBody={replyBody}
                  onReplyBody={setReplyBody}
                  replyMentions={replyMentions}
                  onReplyMentions={setReplyMentions}
                  replyFiles={replyFiles}
                  onReplyPick={(picked) => pickInto(picked, replyFiles, setReplyFiles)}
                  onReplyRemove={(key) =>
                    setReplyFiles((all) => all.filter((f) => f.key !== key))
                  }
                  attachError={attachError}
                  maxFiles={data.upload?.maxFiles ?? 3}
                  saving={saving}
                  onReplySave={() => saveThreadReply(openThread.id)}
                  onStatus={(to) => setStatus(openThread.id, to)}
                  onClose={() => {
                    setSelected(null);
                    setReplyTo(null);
                  }}
                />
              ) : null}

              {/* The hover preview, on the pin the pointer is resting on. Last
                  in the layer and above it in z-order, so when it does coincide
                  with an open thread — hovering one pin while reading another —
                  it is the thing on top, which is the one being pointed at. */}
              {pinnable && hoverPin && previewAt ? (
                <PinPreview
                  ref={previewRef}
                  comment={hoverPin}
                  number={numberOf(hoverPin)}
                  replies={repliesTo(hoverPin.id).length}
                  stale={!!current?.pageHeight && (hoverPin.yPx as number) > current.pageHeight}
                  colour={hoverPin.label ? colourFor(hoverPin.label) : null}
                />
              ) : null}
            </div>
          </div>
        </div>

        {sideOpen ? (
          <CommentSidebar
            api={API as string}
            data={data}
            comments={topLevel}
            repliesTo={repliesTo}
            numberOf={numberOf}
            colourFor={colourFor}
            selected={selected}
            onSelect={(id) => {
              setSelected(id);
              setReplyTo(null);
            }}
            onGoToPage={(to) => {
              setBrowseFrom(to);
              setPage(to);
            }}
            onClose={() => setSideOpen(false)}
            statusFilter={statusFilter}
            onStatusFilter={setStatusFilter}
            saving={saving}
            onStatus={setStatus}
            onAssign={setAssignee}
            onLabel={setLabel}
            onNewLabel={createLabel}
            onReply={saveReply}
          />
        ) : null}
      </main>

      {/* ---------------- The bar ----------------
          At the bottom, and in three clusters: what this review *is* on the
          left, the one control you use constantly in the middle, and what you
          do with the review on the right. The middle is centred on the window
          rather than laid out between the other two, so it does not shift
          sideways as the left cluster's title changes length. */}
      <div className="bar">
        <div className="cluster left">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img className="brand" src="/white-logo-img.svg" alt="" width={14} height={27} />

          <div className="what">
            <a
              className="title"
              href={data.url}
              target="_blank"
              rel="noopener noreferrer"
              title={data.url + captured}
            >
              {data.title}
            </a>
            <span className={'badge ' + data.status}>{data.status}</span>
          </div>

          <button
            type="button"
            className={'barbtn' + (sideOpen ? ' on' : '')}
            onClick={() => setSideOpen((v) => !v)}
            aria-expanded={sideOpen}
            title={sideOpen ? 'Hide the comment list' : 'Show the comment list'}
          >
            💬{' '}
            {topLevel.length
              ? topLevel.length + (topLevel.length === 1 ? ' comment' : ' comments')
              : 'No comments'}
          </button>

          {/* Offered on every review, screenshot or not. Shown as shapes rather
              than words: three of them in a row, and the outline of a phone
              says "phone" faster than the word does — which is why every tool
              that does this draws them.
              
              The name still travels, in the tooltip and to a screen reader,
              because an icon on its own is a guess. Whether a width is captured
              is per page — the reviewer may have commented on the phone layout
              of one page and not of another — so the mark is read off the page
              on screen rather than off the width alone. */}
          <div className="seg icons" id="deviceSeg">
            {(data.devices || []).map((d) => {
              const shot = (data.captures || []).find(
                (c) => c.device === d.key && c.path === onPage
              );
              const busy = shooting?.device === d.key;
              const name = d.label + ' — ' + d.width + 'px';
              return (
                <button
                  type="button"
                  key={d.key}
                  className={
                    (d.key === device ? 'on' : '') + (busy ? ' busy' : shot?.ready ? '' : ' untaken')
                  }
                  disabled={shooting !== null}
                  aria-label={name}
                  aria-pressed={d.key === device}
                  title={
                    shot?.ready
                      ? name
                      : name + ', not captured for this page yet; commenting on it will capture it'
                  }
                  onClick={() => switchDevice(d.key)}
                >
                  <Icon name={DEVICE_ICONS[d.key] || 'monitor'} />
                  {/* What the `+` used to say. A dot rather than a character,
                      because it sits on the shape instead of beside it. */}
                  {busy || !shot?.ready ? <span className="dot" aria-hidden="true" /> : null}
                </button>
              );
            })}
          </div>
        </div>

        {/* The switch. A real slider rather than two buttons: it is the one
            control a reviewer touches over and over, and its state has to be
            readable at a glance from across the page.

            Shown on a captured screenshot as well as a live frame. There is
            nothing to click through to on an image, but "don't place a pin"
            is still worth having — without it, every stray click while reading
            opens a composer. */}
        <div className="cluster centre">
          <button
            type="button"
            className={'modesw' + (mode === 'comment' ? ' commenting' : '')}
            role="switch"
            aria-checked={mode === 'comment'}
            aria-label="Comment mode"
            // Both modes work on every site: Comment on the capture, Browse on
            // the live page — framed directly, or served through this app when
            // the site refuses to be framed. So the switch is only dead while
            // there is nothing captured to go back to.
            // Never disabled while browsing: the reviewer has walked to a page
            // that has no capture yet, and switching to Comment is precisely
            // what asks for one. Disabling it here is what used to send them
            // back to the page the review opened on.
            // Never disabled. Browsing needs no capture, and commenting on a
            // page without one says so and offers to take it — so there is no
            // state where changing your mind should be refused.
            disabled={false}
            title={
              mode === 'browse'
                ? 'Comment: pin notes onto this page'
                : current?.ready
                  ? 'Browse: use the site as a visitor would — links, buttons and all'
                  : 'Waiting for this page to be captured'
            }
            onClick={async () => {
              // Leaving Comment closes anything anchored to a pin: the pins
              // belong to the capture, and Browse is a different surface.
              const next = mode === 'comment' ? 'browse' : 'comment';
              // Each direction keeps the page. Going to Browse hands the frame
              // where commenting was. Coming back, the frame is asked outright
              // rather than trusted to have already said: it is about to be
              // unmounted, and this is the last moment it can be asked.
              if (next === 'comment') {
                // Asked two ways at once, because the frame's answer travels
                // across origins from a document about to be unmounted and can
                // go missing — measured. The server cannot lose it: the proxy
                // is what served the page. The frame is preferred when it
                // answers, being the more immediate of the two.
                const [fromFrame, fromServer] = await Promise.all([
                  askFrame(),
                  API
                    ? call<{ path: string | null }>(API + '/where')
                        .then((r) => r.path)
                        .catch(() => null)
                    : Promise.resolve(null),
                ]);
                const at = fromFrame || fromServer;
                if (at) setPage(at);
              } else {
                setBrowseFrom(onPage);
              }
              setMode(next);
              localStorage.setItem(MODE_KEY, next);
              setPending(null);
              setSelected(null);
            }}
          >
            <span className="lbl">Browse</span>
            <span className="track">
              <span className="knob" />
            </span>
            <span className="lbl">Comment</span>
          </button>
        </div>

        <div className="cluster right">
          {/* Only while browsing: the page is then coming through this app
              rather than straight from the site, which is worth knowing if
              something behaves oddly. In Comment mode the surface is the
              capture, so it would mean nothing. */}
          {browsing ? (
            <span
              className="static-chip"
              title={
                'The site is served through Site Tester on a hostname of its own. That is what makes links work, keeps its cookies, and lets commenting stay on the page you walked to.' +
                (data.canBrowse ? '' : ' This site also refuses to be framed directly, so there is no other way to show it.') +
                // The same test as the frame's sandbox above. Reading PROXY_ORIGIN
                // alone said "restricted" on every review the per-review host
                // serves, which is isolated by that host whether it is set or not.
                (browseIsolated
                  ? ''
                  : ' No separate origin is configured, so the page is sandboxed more tightly and may partly misbehave — set PROXY_ORIGIN.')
              }
            >
              {browseIsolated ? 'Proxied' : 'Proxied (restricted)'}
            </span>
          ) : null}

          <button type="button" className="barbtn" onClick={share} title="Copy the link to this review">
            🔗 Share
          </button>

          {/* Staff only, and the first thing in this bar that `canManage` has
              ever gated — the payload has published it all along for exactly
              this. A guest can read every comment on the link; what they
              cannot do is produce the file that gets sent to a client.

              A button rather than a link, matching the Export in the
              backoffice panel: nothing resets the underline on an <a> in this
              app, and a plain link that 500s replaces the page with the error
              JSON instead of saying what went wrong. */}
          {data.canManage && topLevel.length ? (
            <button
              type="button"
              className="barbtn"
              disabled={exporting}
              title="Download every comment, with screenshots, as a spreadsheet"
              onClick={exportFeedback}
            >
              {exporting ? '⏳ Building…' : '⬇ Export'}
            </button>
          ) : null}

          <button
            type="button"
            className="avatar"
            title={
              myName
                ? 'Commenting as ' + myName + (myEmail ? ' (' + myEmail + ')' : '') +
                  (mustVerify && !myToken ? ' — email not confirmed yet' : '') +
                  ' — click to change'
                : 'Set your name and email'
            }
            onClick={() =>
              askWhoIAm(
                // Nothing has been left yet on a first visit, so the reassurance
                // about existing comments would be about comments that do not
                // exist. Let the dialog use its own introduction instead.
                myName
                  ? {
                      title: 'Change your details',
                      body: mustVerify
                        ? 'Comments you have already left keep the name and email they were made under. A new address is confirmed by code, the same as the first one.'
                        : 'Comments you have already left keep the name and email they were made under.',
                      confirmLabel: 'Save',
                    }
                  : undefined
              )
            }
          >
            {initialsOf(myName)}
          </button>
        </div>
      </div>

      {identityDialog}

      {/* Containered, and announced. Each toast used to pin itself to the same
          point at the bottom of the screen, so two at once landed on top of
          each other — and a message that appears in a corner for five seconds
          reaches nobody using a screen reader without aria-live. */}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div className={'toast' + (t.bad ? ' err' : '')} key={t.id}>
            {t.msg}
          </div>
        ))}
      </div>
    </>
  );
}

const deviceForWidth = (data: PublicReview, w: number) => {
  const hit = (data.devices || []).find((d) => d.width === w);
  return hit ? hit.key : 'desktop';
};

// Up to two letters for the avatar chip. Falls back to a neutral glyph rather
// than an empty circle, because the reviewer has not necessarily said who they
// are yet — that is asked for on their first comment, not on arrival.
function initialsOf(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '👤';
  const letters = parts.length === 1 ? parts[0].slice(0, 2) : parts[0][0] + parts[parts.length - 1][0];
  return letters.toUpperCase();
}
