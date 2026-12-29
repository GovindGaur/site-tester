'use client';

// The Figma design beside the built page, for checking by hand and pinning
// comments on what you find. Ported from public/compare.html.
//
// It also ran an automated comparison — a pixel diff, a per-section drift table
// and a QA pass. That moved into Automated QA as the Design Match mode, where it
// belongs to a run that can be repeated and diffed rather than to a screen
// somebody has open. What stays here is the half a person does.
//
// The page pane was rebuilt with innerHTML there; here it is a small
// discriminated union of states, so "spinner", "live frame", "screenshot" and
// "capture failed" are the same four cases said once.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { call, errorText, sendJson } from '@/lib/api';
import { figmaTokenLabel } from '@/lib/figmaToken';
import { AppShell } from '@/components/shell/AppShell';
import { useAccess } from '@/components/shell/access';
import { ToastProvider, useToast } from '@/components/Toasts';
import { LightboxProvider } from '@/components/Lightbox';
import { HOVER_DELAY_MS } from '@/components/Tooltip';
// The comment layer is the review page's, not a lookalike: same cards, same
// stylesheet, same behaviour. Only the page underneath differs — see
// web/styles/comments.css.
import { CommentComposer } from '@/components/review/CommentComposer';
import { CommentThread } from '@/components/review/CommentThread';
import { PinPreview } from '@/components/review/PinPreview';
import { placeCard } from '@/components/review/cardPlacement';
import { readPicked, toAttachments, type PendingFile } from '@/components/review/Attachments';
import type {
  CompareComment,
  CompareCommentSaved,
  CompareCommentsResponse,
  CompareReviewRef,
  FigmaDevice,
  FigmaFrame,
  FigmaTokenCheck,
  ReviewCommentStatus,
  ReviewLabel,
  ReviewPerson,
  ReviewUploadLimits,
} from '@/types';

type Stage =
  | { kind: 'placeholder'; text: string }
  | { kind: 'spinner' }
  // `proxied` is whether the document is being served through the app — which
  // decides both what the sandbox may grant and what the pane header says.
  | { kind: 'iframe'; url: string; width: number; proxied: boolean }
  | { kind: 'img'; src: string; width: number; alt: string }
  // Carries its own width for the same reason the other two do: it is drawn at
  // the compared width, not at whatever the pane happens to be.
  | { kind: 'error'; message: string; url: string };

interface Note {
  text: string;
  cls: string;
  title?: string;
}

// A comment that has been placed but not yet written down. `pageHeight` is
// measured from the very box the click was measured in, so the clamp the server
// puts on the pin is against the picture that was actually clicked rather than
// against whatever the pane is showing by the time the words are typed.
interface Pending {
  xPct: number;
  yPx: number;
  pageHeight: number;
}

// `scaling` is the prototype player's own fit setting, and it is read off the
// link rather than the embed URL — the share link is what gets encoded into
// `url=`, so the parameter has to go on it before that happens. Without it the
// player presents at actual size: a 1920 frame in an 810px pane showed the
// left-hand 810px of the design and nothing said the rest was there.
//
// `scale-down-width` rather than `fit-width`: it fits the width but never
// enlarges, so a 388px phone frame is still drawn at 388px instead of being
// blown up to fill the pane. The wrapper below is what actually sets the scale
// in the normal case — this is what the player falls back to while the frame
// width is still unknown, and it is set either way rather than depending on
// which of the two lands first.
const figmaEmbedUrl = (link: string) => {
  let inner = link;
  try {
    const u = new URL(link);
    if (!u.searchParams.has('scaling')) u.searchParams.set('scaling', 'scale-down-width');
    inner = u.toString();
  } catch {
    // Not parseable as a URL. It came through a frame lookup that already
    // accepted it, so hand it on untouched rather than refusing to embed.
  }
  return 'https://www.figma.com/embed?embed_host=share&url=' + encodeURIComponent(inner);
};

// What the zoom control steps through, as absolute scales — 100% being the
// design at its real size. Fit is not in the list: it is wherever the pane
// happens to put it, so it is a state of its own rather than a step.
const ZOOM_STEPS = [0.25, 0.5, 0.75, 1, 1.5, 2];

// The next step in `dir` from the scale currently on screen, or undefined at
// either end of the list.
//
// From the scale on screen rather than from the last step taken: at Fit that
// scale is whatever the pane made it — 42% for a 1920 frame in half a 1920
// window — and the first press should move to the step past *that*, not jump to
// wherever the list happens to start. The epsilon is for the same reason: a fit
// that lands on 49.9998% should step up to 75, not back to 50.
const nextZoom = (scale: number, dir: 1 | -1) => {
  const from = scale || 1;
  return dir > 0
    ? ZOOM_STEPS.find((s) => s > from + 0.005)
    : [...ZOOM_STEPS].reverse().find((s) => s < from - 0.005);
};

// A page URL we can actually fetch. The input is `type="url"`, but the button
// sits outside a form, so the browser never runs its own check and a bare word
// reached the server as a page to test.
const isHttpUrl = (s: string) => {
  try {
    const { protocol } = new URL(s);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
};

// Which surface the pane was last used on — Browse or Comment. Remembered for
// the same reason the review page remembers its own: it is a way of working
// rather than a per-run choice, and somebody who came to leave comments should
// not be put back on the live frame by the next Compare.
const MODE_KEY = 'siteTesterCompareMode';

// Above this, a capture width is a desktop or tablet layout and fills the pane
// as it always has. At or below it the frame is a phone, and the page is drawn
// at its real size inside a shell — see `.phone` in compare.css for why.
//
// 600 sits in the gap between the two: phone frames are drawn at 375–430, the
// narrowest tablet at 768. A fixed number rather than "narrower than the pane",
// which would put the shell on and off again as the divider is dragged.
const MOBILE_MAX = 600;

// What the phone shell adds around the page — bezel, border and the gap it sits
// in. Measured off the element rather than restated here, so compare.css stays
// the only place the shell's size is written down.
const px = (cs: CSSStyleDeclaration, ...names: string[]) =>
  names.reduce((n, k) => n + (parseFloat(cs[k as keyof CSSStyleDeclaration] as string) || 0), 0);

const shellBox = (el: HTMLElement | null) => {
  if (!el) return { x: 0, y: 0 };
  const cs = getComputedStyle(el);
  return {
    x: px(cs, 'marginLeft', 'marginRight', 'borderLeftWidth', 'borderRightWidth', 'paddingLeft', 'paddingRight'),
    y: px(cs, 'marginTop', 'marginBottom', 'borderTopWidth', 'borderBottomWidth', 'paddingTop', 'paddingBottom'),
  };
};

/* ---------------- The device the page is drawn inside ----------------

   Figma reports the device its prototype page previews on, so the pane can draw
   that one rather than a phone in general. Everything below turns that one
   string into a shell: what to call it, what colour the body is, and what is cut
   out of the top.

   Deliberately shallow. Figma's preset list is long, undocumented and not ours
   to enumerate, so nothing here depends on recognising an identifier — an
   unknown one still gets its real screen size from `size`, a neutral body and no
   cutout, which is a correct plain shell rather than a wrong iPhone. */

// The part of a preset identifier that names a colour rather than a device.
// Used twice: dropped from the label, and read for the body colour.
const COLOURWAYS: Record<string, string> = {
  MIDNIGHT: '#1d1d1f',
  BLACK: '#1a1a1a',
  GRAPHITE: '#41424a',
  SPACE: '#4b4d52', // SPACE_GRAY / SPACE_BLACK — the second word is dropped with it
  GRAY: '#6b6d72',
  GREY: '#6b6d72',
  SILVER: '#d7d8dc',
  STARLIGHT: '#efe8dd',
  WHITE: '#e8e8ea',
  GOLD: '#d9c08a',
  BLUE: '#2f4a6d',
  PURPLE: '#5f5a7d',
  PINK: '#d8a3ad',
  RED: '#8c2b33',
  GREEN: '#3d5c4a',
  YELLOW: '#d9c26a',
  TITANIUM: '#8f8c88',
  NATURAL: '#b7aea2',
};

// Vendors, dropped from the label — "iPhone 14" reads better than "Apple iPhone
// 14" in a 12px pane header, and the vendor is never the thing in doubt.
const VENDORS = new Set(['APPLE', 'GOOGLE', 'SAMSUNG', 'MICROSOFT', 'SONY', 'ANDROID', 'GENERIC']);

// Written the way the manufacturer writes them. Anything not here is title-cased.
const NAMES: Record<string, string> = { IPHONE: 'iPhone', IPAD: 'iPad', MACBOOK: 'MacBook' };

// The screen's top cut-out, which is the one piece of a phone's face that says
// *which* phone at a glance. Matched on the model rather than listed per
// colourway, and anything unrecognised gets none — a notch drawn on a device
// that has none is worse than no notch at all.
const island = /IPHONE_(1[4-9]|[2-9]\d)_PRO|IPHONE_(1[5-9]|[2-9]\d)/;
const notch = /IPHONE_(X|XS|XR|1[0-4])/;

interface Shell {
  /** The device's own screen width, which the frame does not have to fill. */
  screen: number;
  label: string;
  body: string;
  cutout: 'island' | 'notch' | null;
}

function shellFor(device: FigmaDevice | null, frameWidth: number): Shell {
  const id = device?.presetIdentifier || '';
  const parts = id.split('_').filter(Boolean);
  const colour = parts.find((p) => COLOURWAYS[p]);
  const words = parts.filter((p) => !VENDORS.has(p) && !COLOURWAYS[p]);
  return {
    // A CUSTOM device has a size and no name; a page with no device has neither,
    // and then the frame's own width is the only screen there is.
    screen: device?.size?.width || frameWidth,
    label: words.map((w) => NAMES[w] || w.charAt(0) + w.slice(1).toLowerCase()).join(' '),
    body: (colour && COLOURWAYS[colour]) || '#1c1c1e',
    cutout: island.test(id) ? 'island' : notch.test(id) ? 'notch' : null,
  };
}

// The pane header's controls read as text until you go near them: no chrome, a
// border only on hover. There are two of them now, so it is said once.
const HEAD_BTN =
  ' inline-flex items-center gap-1 cursor-pointer rounded px-1.5 py-0.5' +
  ' bg-transparent border border-solid border-transparent [font-family:inherit]' +
  ' transition-colors hover:border-current hover:bg-black/5';

// The two ways the page pane can be drawn, plus the request to pick between
// them from the response headers.
type CaptureMode = 'iframe' | 'shot';
type CaptureRequest = CaptureMode | 'auto';

// What the pane header says about the live frame. Two states rather than one,
// because they behave differently and the difference is visible: only the
// proxied one can get past a currency or consent gate.
const FRAME_PROXIED =
  'Served through this app, so the page can be used: currency and consent pop-ups are ' +
  'cleared for you, and links keep you inside the pane.';
const FRAME_DIRECT =
  'Framed straight from the site. A framed page cannot store the answer to a currency or ' +
  'consent pop-up, so one may sit over the page and refuse to close however often you ' +
  'click it. Capture a screenshot instead to see the page without it.';

// What the server is configured with, said at the top of the screen rather than
// at the end of a minute-long run — which is when the token used to be examined.
//
// Read-only. The field that used to sit in the bar moved to Administration →
// Settings, beside the mail server: it is a server-wide credential read from a
// file on every request, not a per-run input, and it does not belong in the row
// of boxes you fill in each time you compare something. The instructions for
// making one moved with it.
//
// A separate component because it asks useAccess(), and that provider lives
// inside AppShell — a hook called in Compare() itself sits above it in the tree
// and would always read "signed out".
function TokenStatus({ state }: { state: FigmaTokenCheck | null }) {
  const { isSuperAdmin } = useAccess();
  const label = figmaTokenLabel(state);
  return (
    <div className="cmp-tokenstate">
      <span className="fieldset-label">Figma token</span>
      <span className={'token-state' + (label.bad ? ' bad' : '')}>{label.text}</span>
      {/* Only a super admin can reach Settings (it is neither hideable nor
          grantable — see shell/nav.ts), so linking everybody there would be a
          link to the sites table for most people. Anybody else is told who to
          ask, and only when there is something to ask about. */}
      {isSuperAdmin ? (
        <a href="/dashboard?panel=settingsPanel">
          {label.bad || state?.editable === false ? 'Open Settings' : 'Change it in Settings'}
        </a>
      ) : label.bad ? (
        <span className="cmp-tokenhint">
          a super admin sets this under Administration → Settings
        </span>
      ) : null}
    </div>
  );
}

// The page's own toast host. This page reported its one failure — a report that
// would not download — with window.alert(), the only one left in the app, while
// the dashboard had said everything through a toast for as long as it has
// existed. Same news, so the same shape of message.
export function ComparePage() {
  return (
    <ToastProvider>
      {/* An image attached to a comment opens full size from the pin it is on,
          exactly as it does on the review page — the thread card is the same
          component, and it expects somewhere to open one. */}
      <LightboxProvider>
        <Compare />
      </LightboxProvider>
    </ToastProvider>
  );
}

function Compare() {
  const toast = useToast();

  const [figma, setFigma] = useState('');
  const [page, setPage] = useState('');
  // What the server is configured with, asked once on open. The value itself
  // never comes back — only whether there is one and whether Figma accepts it.
  const [tokenState, setTokenState] = useState<FigmaTokenCheck | null>(null);


  const [figmaLink, setFigmaLink] = useState<string | null>(null);
  const [figmaNote, setFigmaNote] = useState('');
  // The frame's own width, kept as a number rather than only inside the note
  // string: it is what the design pane divides by to work out its scale.
  const [figmaWidth, setFigmaWidth] = useState(0);
  // How the design pane is scaled, and what that came out as. 'fit' is a
  // request rather than a number — the pane is resizable, so the scale it means
  // changes with every divider drag — and `figmaScale` is what it resolved to,
  // which is what the control has to show and step from.
  const [zoom, setZoom] = useState<number | 'fit'>('fit');
  const [figmaScale, setFigmaScale] = useState(0);
  // The same pair for the page pane, and deliberately not shared with the two
  // above. The panes are different widths and can be dragged to any ratio, so
  // one scale cannot mean "fitted" on both at once — and reading a design
  // against a page is as often "both at 100%" as it is "both fitted", which one
  // number could not express either.
  const [pageZoom, setPageZoom] = useState<number | 'fit'>('fit');
  const [pageScale, setPageScale] = useState(0);
  const [stage, setStage] = useState<Stage>({
    kind: 'placeholder',
    text: 'Your designed page will render here.',
  });
  const [note, setNote] = useState<Note>({ text: '', cls: 'mode' });

  // Opening both panes reads the Figma frame first, which is a round trip worth
  // showing. `results`, `resultError`, `showingDiff` and the poll token that sat
  // beside this went with the automated comparison.
  const [opening, setOpening] = useState(false);

  // What Compare was last clicked with. The stage re-renders from these rather
  // than from the live inputs, so editing a field does not move the panes.
  // `screen` is what the scaler is sized to, which is the device's screen rather
  // than the frame when Figma named one — a 388px design previewed on a 390px
  // phone sits in a 390px screen, exactly as it does in Figma.
  const cur = useRef({ pageUrl: '', width: '1440', screen: 1440 });

  // Whether the frame this compare ran against is a phone, and whether the user
  // has since asked for the pane-filling view anyway. Kept apart: the first is a
  // fact about the design and survives every re-render of the pane, the second
  // is a preference and is dropped when a new compare starts.
  const [phone, setPhone] = useState(false);
  const [fitWidth, setFitWidth] = useState(false);
  const framed = phone && !fitWidth;
  // What Figma says this design is previewed on. Only the shell reads it.
  const [device, setDevice] = useState<FigmaDevice | null>(null);
  const shell = shellFor(device, parseInt(cur.current.width, 10) || 390);

  /* ---------------- Comments on the page ----------------

     Pins dropped on the page pane. They are review comments — the same rows the
     Visual feedback panel lists and a share link shows — because "the hero sits
     40px too low" is the same note whoever leaves it. The review that holds
     them is created by the first one and not before, so a page nobody commented
     on leaves nothing behind. See /api/comparecomments.

     The cards are the review page's own: CommentComposer and CommentThread, on
     the stylesheet both pages load. That is not a saving, it is the point — a
     comment left here and a comment left on the share link are the same thing,
     and the moment the two screens draw their own version of it they start
     disagreeing about what a comment can carry.

     They go on the screenshot rather than the live frame, and that is not a
     shortcut. A framed page scrolls inside itself and is on another origin, so
     how far down the *document* a click landed — which is the whole of what a
     pin is — cannot be worked out from this side. The review page pins on an
     image for the same reason. Turning commenting on captures one. */

  // The page the pins on screen belong to, and the width they were placed at.
  // Taken from the Compare that rendered the pane rather than from the URL
  // field, which is being typed in: a pin has to describe what is on screen.
  const [commentPage, setCommentPage] = useState<{ url: string; width: number } | null>(null);
  const [comments, setComments] = useState<CompareComment[]>([]);
  // The review holding them, once there is one. Null until the first comment
  // makes it — which is what the pane says out loud when that happens.
  const [commentReview, setCommentReview] = useState<CompareReviewRef | null>(null);
  // What the cards need that is not a comment: who `@` offers, the labels on
  // offer, what an upload may be, and whether this review still takes writes.
  // All of it is answered for a page with no review yet as well.
  const [people, setPeople] = useState<ReviewPerson[]>([]);
  const [labels, setLabels] = useState<ReviewLabel[]>([]);
  const [upload, setUpload] = useState<ReviewUploadLimits | null>(null);
  const [canComment, setCanComment] = useState(true);
  const [closedReason, setClosedReason] = useState('');
  const [commenting, setCommenting] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const [savingPin, setSavingPin] = useState(false);
  // Which pin is open for reading. Never open at the same time as a composer:
  // one is what somebody said, the other is what is about to be said.
  const [openPin, setOpenPin] = useState<number | null>(null);
  // Which pin the pointer is resting on, once it has rested long enough.
  const [hovered, setHovered] = useState<number | null>(null);

  // The composer's own fields, and the reply box's. Two of each for the reason
  // the review page keeps two: a reply can be open on an old pin while a new
  // one is being written, and a picture belongs to the box it was dropped into.
  const [newBody, setNewBody] = useState('');
  const [newLabel, setNewLabel] = useState('');
  const [newMentions, setNewMentions] = useState<string[]>([]);
  const [newFiles, setNewFiles] = useState<PendingFile[]>([]);
  const [replyTo, setReplyTo] = useState<number | null>(null);
  const [replyBody, setReplyBody] = useState('');
  const [replyMentions, setReplyMentions] = useState<string[]>([]);
  const [replyFiles, setReplyFiles] = useState<PendingFile[]>([]);
  // Why the last pick was refused. Shown in the box rather than as a toast,
  // because it is about the box you are looking at and has to stay on screen
  // while you choose a different file.
  const [attachError, setAttachError] = useState<string | null>(null);

  // The pin layer, and the two cards that float in it. The layer is a sibling
  // of the zoomed page rather than a child, so a marker is 26px at every zoom —
  // see the box it is given in PageStage.
  const pinsRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLDivElement>(null);
  const threadRef = useRef<HTMLDivElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Where the picture actually is, in rendered pixels, measured rather than
  // computed: the page is drawn at four different sizes in this pane — fitted,
  // zoomed, inside a phone shell, and narrower than the screen it is shown on —
  // and the layer has to sit exactly on the image in all four.
  const [pinBox, setPinBox] = useState({ left: 0, top: 0, width: 0, height: 0 });

  const [leftPct, setLeftPct] = useState<number | null>(null);
  const splitRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const scalerRef = useRef<HTMLDivElement>(null);
  const phoneRef = useRef<HTMLDivElement>(null);
  const figmaStageRef = useRef<HTMLDivElement>(null);
  const figmaScalerRef = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const [dragActive, setDragActive] = useState(false);

  // Prefill from ?url= / ?figma= (so we can jump here from the main tester).
  // Read from location rather than through the router: this page is exported as
  // a static file and the query string is only ever known in the browser.
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    if (params.get('url')) setPage(params.get('url') as string);
    if (params.get('figma')) setFigma(params.get('figma') as string);
  }, []);

  /* ---------------- Scaling ----------------
     Scale each pane's content so it fills the pane width. Uses CSS `zoom` so
     scroll height stays correct.

     This used to say the Figma side "always fits its pane", and built the page
     side to match something that was not happening: the embed was handed the
     pane at 100% and the prototype player presented at actual size, so a 1920
     design sat in an 810px pane with two thirds of it off the right-hand edge
     while the page beside it was neatly fitted. Both sides are scaled here now.

     Inside the phone shell that scaling only ever shrinks. Filling the pane
     means a 388px design at roughly 2x, and the Figma side beside it draws the
     same design inside a device frame a third of that size — same content, and
     nothing about the two panes that could be read against each other.

     Both of those are what Fit means, and both are only the default. An
     explicit zoom is a number and is taken as one: it is the answer to "show me
     this at the size it will really be", and a clamp that quietly ignored it
     would make the control lie about what it is doing. */
  const fitPage = useCallback(() => {
    const el = stageRef.current;
    const scaler = scalerRef.current;
    if (!el || !scaler) return;
    const W = parseInt(cur.current.width, 10) || 1440;
    const box = shellBox(phoneRef.current);
    // Divide by what is actually being laid out. Framed, that is the device's
    // screen — 2px wider than this frame on an iPhone 14 — and measuring against
    // the frame instead put the shell over the edge of the pane by the
    // difference.
    const fit = (el.clientWidth - box.x) / (framed ? cur.current.screen : W);
    const s = pageZoom === 'fit' ? (framed ? Math.min(1, fit) : fit) : pageZoom;
    scaler.style.zoom = String(s);
    // Fill what is left of the pane height after the shell has taken its own.
    const f = scaler.querySelector('iframe');
    if (f) (f as HTMLIFrameElement).style.height = (el.clientHeight - box.y) / s + 'px';
    setPageScale(s);
  }, [framed, pageZoom]);

  /* The same thing for the design pane, against the frame's width rather than
     the capture width: the embed draws the frame, and for a 2x design those two
     are not the same number.

     The phone clamp is the page side's, for the page side's reason — a 388px
     design blown up to fill the pane cannot be read against a 388px design that
     was not. Here it also keeps `scale-down-width` above and the wrapper saying
     the same thing rather than fighting over the same frame. */
  const fitFigma = useCallback(() => {
    const el = figmaStageRef.current;
    const scaler = figmaScalerRef.current;
    if (!el || !scaler) return;
    // No frame width yet — nothing to divide by, so the embed is left at the
    // pane's own size, which is how it was drawn before any of this existed.
    const fit = figmaWidth ? el.clientWidth / figmaWidth : 1;
    const s = zoom === 'fit' ? (framed ? Math.min(1, fit) : fit) : zoom;
    scaler.style.zoom = String(s);
    // Fill the pane height after the zoom, so the player gets a viewport the
    // shape of the pane and scrolls the design inside itself.
    const f = scaler.querySelector('iframe');
    if (f) (f as HTMLIFrameElement).style.height = el.clientHeight / s + 'px';
    setFigmaScale(s);
  }, [figmaWidth, zoom, framed]);

  /* Where the picture has ended up, which is the box the pin layer is laid in.
     Measured rather than worked out: the page is drawn fitted, zoomed past the
     pane, centred inside a phone shell, and narrower than the screen it is
     shown on, and the layer has to sit exactly on the image in all four.

     Compared before it is stored, because this runs from a layout effect and
     setting state with a fresh object every pass is a render loop. */
  const measurePins = useCallback(() => {
    const img = imgRef.current;
    const wrap = phoneRef.current;
    if (!img || !wrap) return;
    const a = img.getBoundingClientRect();
    const b = wrap.getBoundingClientRect();
    const next = { left: a.left - b.left, top: a.top - b.top, width: a.width, height: a.height };
    setPinBox((was) =>
      Math.abs(was.left - next.left) < 0.5 &&
      Math.abs(was.top - next.top) < 0.5 &&
      Math.abs(was.width - next.width) < 0.5 &&
      Math.abs(was.height - next.height) < 0.5
        ? was
        : next
    );
  }, []);

  useLayoutEffect(() => {
    fitPage();
    // After the zoom is applied, never before: it is set imperatively on the
    // scaler and it is what decides the size being measured.
    measurePins();
  }, [stage, leftPct, fitPage, measurePins]);

  useLayoutEffect(() => {
    fitFigma();
  }, [figmaLink, leftPct, fitFigma]);

  useEffect(() => {
    const onResize = () => {
      fitPage();
      fitFigma();
      measurePins();
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [fitPage, fitFigma, measurePins]);

  // One per pane. The step rule is shared (see nextZoom); the state it lands in
  // is not. A missing `next` means the list has run out, which the button is
  // disabled at — so this is only reached by a keyboard repeat racing the
  // re-render, and doing nothing is the right answer.
  const stepZoom = useCallback(
    (dir: 1 | -1) => {
      const next = nextZoom(figmaScale, dir);
      if (next) setZoom(next);
    },
    [figmaScale]
  );

  const stepPageZoom = useCallback(
    (dir: 1 | -1) => {
      const next = nextZoom(pageScale, dir);
      if (next) setPageZoom(next);
    },
    [pageScale]
  );

  // Blob URLs from a captured screenshot. Released once the stage moves on, so
  // repeated comparisons do not pile them up.
  useEffect(() => {
    if (stage.kind !== 'img' || !stage.src.startsWith('blob:')) return;
    const url = stage.src;
    return () => URL.revokeObjectURL(url);
  }, [stage]);

  /* ---------------- Rendering the page pane ---------------- */

  const showScreenshot = useCallback(async (url: string, w: string) => {
    setStage({ kind: 'spinner' });
    setNote({ text: 'capturing…', cls: 'mode shot' });
    try {
      const r = await fetch('/api/screenshot?url=' + encodeURIComponent(url) + '&width=' + w);
      if (!r.ok) {
        const j = await r.json().catch(() => ({}));
        throw new Error(j.error || 'HTTP ' + r.status);
      }
      const blob = await r.blob();
      setStage({
        kind: 'img',
        src: URL.createObjectURL(blob),
        width: parseInt(w, 10),
        alt: 'Screenshot of ' + url,
      });
      setNote({ text: 'screenshot', cls: 'mode shot' });
    } catch (e) {
      setStage({ kind: 'error', message: errorText(e), url });
      setNote({ text: 'capture failed', cls: 'mode shot' });
    }
  }, []);

  // The live pane, served through the app rather than framed straight off the
  // site.
  //
  // A framed page cannot answer an entry gate. Measured on a real shop:
  // `document.cookie` writes inside the frame silently fail, so clicking the
  // currency changed nothing, reloading brought the modal straight back, and
  // every click aimed at the page landed on the overlay instead. Proxying does
  // not make the gate answerable — the frame is still a different site, so the
  // cookie still does not get written. What it buys is that the document passes
  // through the server, which injects the rule that takes the gate down. There
  // is then nothing to answer.
  //
  // Falls back to framing the site directly — what this did before — because a
  // gated page is still worth more than an empty pane. The header says which of
  // the two you are looking at, and why.
  const showLiveFrame = useCallback(async (url: string, w: string, title = '') => {
    let src = url;
    let proxied = false;
    let why = '';
    try {
      const r = await fetch('/api/comparepage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url }),
      });
      const data = await r.json().catch(() => ({}));
      if (r.ok && data.url) {
        src = data.url;
        proxied = true;
      } else {
        why = data.error || 'HTTP ' + r.status;
      }
    } catch (e) {
      why = errorText(e);
    }
    setStage({ kind: 'iframe', url: src, width: parseInt(w, 10), proxied });
    setNote({
      text: proxied ? 'live iframe' : 'live iframe — direct',
      cls: 'mode iframe',
      title: [title, proxied ? FRAME_PROXIED : FRAME_DIRECT + (why ? '\n\n' + why : '')]
        .filter(Boolean)
        .join('\n\n'),
    });
  }, []);

  const renderPage = useCallback(
    async (url: string, w: string, want: CaptureRequest) => {
      if (!url) {
        setStage({ kind: 'placeholder', text: 'No page URL provided.' });
        return;
      }
      if (want === 'iframe') return showLiveFrame(url, w);
      if (want === 'shot') return showScreenshot(url, w);

      // Auto: check headers; embed live if framing is allowed, else screenshot.
      setStage({ kind: 'spinner' });
      setNote({ text: 'checking…', cls: 'mode' });
      let framable = true;
      let reason = '';
      try {
        const r = await fetch('/api/framecheck?url=' + encodeURIComponent(url));
        const data = await r.json();
        framable = !!data.framable;
        reason = data.reason || '';
      } catch {
        framable = true;
      }
      if (framable) {
        await showLiveFrame(url, w, reason);
      } else {
        await showScreenshot(url, w);
        setNote((n) => ({ ...n, title: reason }));
      }
    },
    [showScreenshot, showLiveFrame]
  );

  // Auto reads response headers, and headers are not the whole story: a site can
  // pass the check and still blank the frame with a JS frame-buster, and a
  // framecheck that throws is treated as "framable" because we cannot tell. So
  // the resolved mode is shown in the pane header and can be overridden there,
  // after you have seen what it produced — rather than asked for up front, which
  // is a question nobody can answer before the first render.

  // Ask the server what it is configured with, once, when the page opens.
  //
  // The token is the server's — see lib/figma.js — so there is nothing to type
  // and nothing to save here. This exists so a Compare screen that cannot work
  // says so at the top rather than at the end of a minute-long run, which is
  // when the token used to be examined.
  useEffect(() => {
    let live = true;
    call<FigmaTokenCheck>('/api/figmatoken')
      .then((r) => live && setTokenState(r))
      // The request itself failed, so we know nothing about the token — not that
      // there isn't one. `configured: false` here is what put "not set" on screen
      // whenever the API was restarting or Figma was slow, and sent people back
      // to the field to retype a token that was saved and valid.
      .catch((e) => live && setTokenState({ valid: null, reason: errorText(e) }));
    return () => {
      live = false;
    };
  }, []);

  // The token used to live here, and a revoked one would sit in the browser for
  // good otherwise — looking saved, failing every run. One line, once.
  useEffect(() => {
    localStorage.removeItem('figmaToken');
  }, []);

  // An automated comparison used to start here: a POST to /api/autocompare, then
  // polling for a pixel diff, a per-section drift table and a QA pass over the
  // page. It moved into Automated QA, where the Design Match mode performs it
  // during a run and exports it as a Word document — a comparison belongs to a
  // run that can be repeated and diffed, not to a screen somebody has open.
  //
  // What is left here is the half that was never automatic: the design beside
  // the built page, looked at by a person, with comments pinned on it.

  // Opening on an empty form used to do nothing you could see: renderPage()
  // painted a placeholder deep inside the pane and nothing said a field was
  // missing. Say it here, before any of that runs.
  //
  // Both fields are required. Without the Figma link there is no frame, and
  // without a frame there is no width — and the width is what both panes are
  // rendered at and what pins are placed against.
  async function onOpen() {
    const f = figma.trim();
    const p = page.trim();
    if (!p) {
      toast('Add a page URL first.');
      return;
    }
    if (!isHttpUrl(p)) {
      toast('That page URL does not look right — it should start with http:// or https://');
      return;
    }
    if (!f) {
      toast('Add a Figma share link — this screen shows a design beside the built page.');
      return;
    }
    // Checked from what the server said on open, so the refusal names the fix
    // rather than pointing at a field that no longer exists.
    //
    // Only a definite "no" blocks. When we could not reach Figma to check
    // (`valid === null`) the token may well be fine, and refusing to start would
    // turn a blip on page load into a button that does nothing.
    if (tokenState && tokenState.valid === false) {
      toast(tokenState.reason || 'No Figma token is configured on the server.');
      return;
    }

    // Ask the frame how wide it is before anything renders. This is the whole
    // reason /api/figmaframe exists separately from everything else: the page
    // must be captured at the width the design was drawn for, and that width is
    // also what pins are placed against (see setCommentPage below).
    setOpening(true);
    let frame: FigmaFrame;
    try {
      frame = await sendJson<FigmaFrame>('/api/figmaframe', { figmaUrl: f });
    } catch (e) {
      setOpening(false);
      toast('Could not read that Figma frame: ' + errorText(e));
      return;
    }

    // A heads-up, not a refusal: the panes still open, and a 2x design is worth
    // looking at even though the page beside it is captured at half its width.
    if (frame.tooWide) {
      toast(
        `Figma frame is ${frame.frameWidth}px wide — wider than any real screen ` +
          `(max ${frame.maxWidth}px). It looks like a 2x design, so the page is ` +
          `captured at ${frame.captureWidth}px beside it.`
      );
    }

    const w = String(frame.captureWidth);
    // The device's screen if Figma named one, and never narrower than the frame:
    // a design drawn wider than the device it is previewed on would otherwise be
    // clipped by its own shell.
    const dev = frame.device || null;
    cur.current = {
      pageUrl: p,
      width: w,
      screen: Math.max(frame.captureWidth, dev?.size?.width || 0),
    };
    // Whether this design is a phone one, decided here alongside the width it
    // came from. Still the capture width rather than the device: the device may
    // be absent, and the shell must appear on the same designs either way.
    //
    // The override goes with it: it was a choice about the last frame, and this
    // may not even be the same shape of design.
    setDevice(dev);
    setPhone(frame.captureWidth <= MOBILE_MAX);
    setFitWidth(false);
    setPending(null);
    setOpenPin(null);
    // Which page the pins on screen are about, and the width they will be
    // placed at — the capture width, because that is what the picture they land
    // on is rendered at. Setting it is what fetches whatever is already there.
    setCommentPage({ url: p, width: frame.captureWidth });
    setFigmaLink(f);
    // The frame width, not the capture width: the embed draws the frame, so a
    // 2x design is 3840 here and 1920 on the other side of the divider.
    setFigmaWidth(frame.frameWidth || frame.captureWidth || 0);
    // Dropped with the phone override, and for the same reason: a zoom is a
    // choice about the frame that was on screen, not about this one.
    setZoom('fit');
    setPageZoom('fit');
    setFigmaNote(frame.name ? `${frame.name} — ${frame.frameWidth}×${frame.frameHeight}` : '');
    // On the surface this browser was last using. Browse is the default — this
    // screen starts with looking — and Auto is what decides how the live frame
    // is served, which is the one thing the switch does not say.
    const want = remembered();
    setCommenting(want === 'comment');
    renderPage(p, w, want === 'comment' ? 'shot' : 'auto');
    setOpening(false);
  }

  /* ---------------- Placing and reading pins ---------------- */

  // Everything this page's comments need, in one answer: the pins already here,
  // and the vocabulary the cards are drawn from. Asked again after every write
  // rather than patched in place — a reply changes a thread, a mention changes
  // who `@` will offer next time, and an attachment changes what is left of the
  // upload budget. One round trip is cheaper than three ways to be stale.
  const loadComments = useCallback(
    async (url: string) => {
      const r = await call<CompareCommentsResponse>(
        '/api/comparecomments?url=' + encodeURIComponent(url)
      );
      setComments(r.comments);
      setCommentReview(r.review);
      setPeople(r.people || []);
      setLabels(r.labels || []);
      setUpload(r.upload || null);
      setCanComment(r.canComment);
      setClosedReason(r.reason || '');
      return r;
    },
    []
  );

  // Pick up whatever was left here last time. Every Compare asks, because a
  // page you come back to still having its comments on it is the point.
  useEffect(() => {
    if (!commentPage) return;
    let live = true;
    setComments([]);
    setCommentReview(null);
    setPending(null);
    setOpenPin(null);
    setReplyTo(null);
    loadComments(commentPage.url).catch((e) => {
      // Said out loud rather than swallowed. A page with no comments and a page
      // whose comments failed to load look identical, and the second one
      // invites somebody to write the same note a second time.
      if (live) toast('Could not load the comments on this page: ' + errorText(e));
    });
    return () => {
      live = false;
    };
  }, [commentPage, loadComments, toast]);

  // What this browser was last doing here. Browse unless it says otherwise,
  // including when storage is unavailable — a first visit and a private window
  // should open the same way.
  const remembered = (): 'browse' | 'comment' => {
    try {
      return localStorage.getItem(MODE_KEY) === 'comment' ? 'comment' : 'browse';
    } catch {
      return 'browse';
    }
  };

  // Commenting needs the picture, so asking for it captures one. The live frame
  // and the diff turn it off again where they are asked for, rather than
  // leaving the mode on over a pane it cannot work in.
  /* Which of the two surfaces the pane is showing, and the only thing that
     decides it.

     Browse is the live page, served through this app so its pop-ups can be
     cleared; Comment is the screenshot, which is the only surface a pin can be
     placed on — a framed page scrolls inside itself and is on another origin,
     so how far down the *document* a click landed cannot be worked out from
     here. The review page pins on an image for exactly the same reason.

     Remembered, because it is a way of working rather than a per-run choice:
     somebody who came to leave comments should not be put back on the live
     frame by the next Compare. */
  function setSurface(next: 'browse' | 'comment') {
    if (!cur.current.pageUrl) return;
    const want = next === 'comment';
    try {
      localStorage.setItem(MODE_KEY, next);
    } catch {
      // A browser refusing storage is not a reason to refuse the switch.
    }
    // Leaving Comment closes anything anchored to a pin: the cards belong to
    // the capture, and Browse is a different surface.
    setPending(null);
    setOpenPin(null);
    setReplyTo(null);
    setCommenting(want);
    renderPage(cur.current.pageUrl, cur.current.width, want ? 'shot' : 'iframe');
  }

  // Where the click landed, in page coordinates. The layer is laid over the
  // picture at its rendered size, so the fraction across is a ratio of the box
  // and the distance down has to be divided back out of the scale — the same
  // sum the review page does, for the same reason.
  function placePin(e: React.MouseEvent<HTMLDivElement>) {
    // Paused, closed and past-deadline reviews are read-only here exactly as
    // they are on the share link. Comment mode still opens — the pins on the
    // page are worth reading — but a click no longer starts a new one, and it
    // says why rather than opening a box that cannot be saved.
    if (!canComment) {
      toast(closedReason || 'This page is not taking new comments at the moment.');
      return;
    }
    const box = e.currentTarget.getBoundingClientRect();
    if (!box.width || !box.height) return;
    const s = pageScale || 1;
    setOpenPin(null);
    setReplyTo(null);
    setNewBody('');
    setNewLabel('');
    setNewMentions([]);
    setNewFiles([]);
    setAttachError(null);
    setPending({
      xPct: Math.min(1, Math.max(0, (e.clientX - box.left) / box.width)),
      yPx: Math.max(0, Math.round((e.clientY - box.top) / s)),
      pageHeight: Math.round(box.height / s),
    });
  }

  // One handler for both boxes, the review page's: the checks are the server's
  // numbers applied early, so nobody waits for an upload that was always going
  // to be refused.
  async function pickInto(picked: File[], current: PendingFile[], set: (next: PendingFile[]) => void) {
    if (!picked.length) return;
    try {
      const { items, error } = await readPicked(picked, current, upload || undefined);
      setAttachError(error);
      if (items.length) set([...current, ...items]);
    } catch {
      setAttachError('That file could not be read.');
    }
  }

  // Only the people still named in the text are sent. Picking somebody and then
  // deleting the words is a change of mind, and it must not still reach them.
  const stillNamed = (body: string, ids: string[]) =>
    ids.filter((id) => {
      const person = people.find((p) => p.id === id);
      return !!person && body.includes('@' + person.name);
    });

  async function savePin() {
    if (!pending || !commentPage || savingPin) return;
    const body = newBody.trim();
    if (!body) {
      toast('Write what needs to change here first.');
      return;
    }
    setSavingPin(true);
    try {
      const r = await sendJson<CompareCommentSaved>('/api/comparecomments', {
        url: commentPage.url,
        width: commentPage.width,
        body,
        label: newLabel,
        xPct: pending.xPct,
        yPx: pending.yPx,
        pageHeight: pending.pageHeight,
        mentions: stillNamed(body, newMentions),
        attachments: toAttachments(newFiles),
      });
      setPending(null);
      setNewBody('');
      setNewLabel('');
      setNewMentions([]);
      setNewFiles([]);
      setAttachError(null);
      await loadComments(commentPage.url);
      // Only on the one that made the review. Dropping a pin has just put this
      // page in the Visual feedback list — worth knowing once, and invisible
      // from here otherwise.
      if (r.created) {
        toast('Saved — this page is now in Visual feedback, where the rest of its comments live.', true);
      }
    } catch (e) {
      toast('Could not save that comment: ' + errorText(e));
    } finally {
      setSavingPin(false);
    }
  }

  async function saveReply(id: number) {
    if (!commentPage || savingPin) return;
    const body = replyBody.trim();
    if (!body) {
      toast('Write something first.');
      return;
    }
    setSavingPin(true);
    try {
      await sendJson<CompareCommentSaved>('/api/comparecomments', {
        url: commentPage.url,
        width: commentPage.width,
        parentId: id,
        body,
        mentions: stillNamed(body, replyMentions),
        attachments: toAttachments(replyFiles),
      });
      setReplyTo(null);
      setReplyBody('');
      setReplyMentions([]);
      setReplyFiles([]);
      setAttachError(null);
      await loadComments(commentPage.url);
    } catch (e) {
      toast('Could not save that reply: ' + errorText(e));
    } finally {
      setSavingPin(false);
    }
  }

  async function setPinStatus(id: number, to: ReviewCommentStatus) {
    if (!commentPage) return;
    try {
      await sendJson('/api/comparecomments/' + id + '/status', {
        url: commentPage.url,
        status: to,
      });
      await loadComments(commentPage.url);
    } catch (e) {
      toast('Could not change that comment: ' + errorText(e));
    }
  }

  /* ---------------- Hovering a pin ----------------
     Rest the pointer on a marker and the comment shows itself, so a page of
     pins can be read by running down it rather than by opening each one. Same
     card and same dwell as the review page. */

  // Hover is a pointer idea, and a touch screen does not have one — it
  // synthesises mouseenter on tap.
  const [canHover, setCanHover] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia('(hover: hover) and (pointer: fine)');
    const read = () => setCanHover(mq.matches);
    read();
    mq.addEventListener('change', read);
    return () => mq.removeEventListener('change', read);
  }, []);

  const cancelHover = useCallback(() => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
    hoverTimer.current = null;
  }, []);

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

  useEffect(() => cancelHover, [cancelHover]);

  // The two keys anybody writing in a box expects to work. Nothing else is
  // bound: this is prose, and a page that swallows letters as shortcuts is
  // worse than one with none.
  //
  // Registered on every render on purpose — the handlers it calls close over
  // the text being typed, and a listener attached once would save whatever was
  // in the box when it was attached.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (pending) setPending(null);
        else if (replyTo !== null) setReplyTo(null);
        return;
      }
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        if (pending) {
          e.preventDefault();
          savePin();
        } else if (replyTo !== null) {
          e.preventDefault();
          saveReply(replyTo);
        }
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  /* ---------------- Draggable divider ---------------- */

  useEffect(() => {
    const onUp = () => {
      dragging.current = false;
      setDragActive(false);
    };
    const onMove = (e: MouseEvent) => {
      if (!dragging.current) return;
      const rect = splitRef.current?.getBoundingClientRect();
      if (!rect) return;
      let pct = ((e.clientX - rect.left) / rect.width) * 100;
      pct = Math.max(10, Math.min(90, pct));
      setLeftPct(pct); // fitPage runs from the layout effect once this lands
    };
    window.addEventListener('mouseup', onUp);
    window.addEventListener('mousemove', onMove);
    return () => {
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('mousemove', onMove);
    };
  }, []);

  /* Which pins belong on what is on screen.

     A pin's Y is a distance down the document, and a document laid out at 1440
     is not the same document laid out at 1920 — so a comment left at another
     width would be drawn somewhere its author never pointed at. Those are
     counted rather than drawn, and rather than hidden: "two more, left at
     another width" is the difference between a page with no feedback on it and
     one whose feedback is somewhere else.

     Numbered across every pin on the page, not across the ones being drawn, so
     a pin keeps its number whatever width it is looked at. The gaps that leaves
     are the point. */
  // Replies are threaded under their parent rather than pinned, so they are not
  // markers and are not numbered. `repliesTo` is how the thread card finds them.
  const topLevel = comments.filter((c) => !c.parentId);
  const repliesTo = (id: number) => comments.filter((c) => c.parentId === id);
  const pinned = topLevel.filter((c) => c.xPct !== null && c.yPx !== null);
  const pinNumber = new Map(pinned.map((c, i) => [c.id, i + 1]));
  const numberOf = (c: CompareComment) => pinNumber.get(c.id) || 0;
  const pinsHere = pinned.filter((c) => !c.width || !commentPage || c.width === commentPage.width);
  const pinsElsewhere = pinned.length - pinsHere.length;
  const colourFor = (name: string) => labels.find((l) => l.name === name)?.colour || '#6e5c79';

  // The two cards, each anchored to a pin. A thread only opens on a pin that is
  // actually on screen: a comment left at another width has no position here,
  // and the header says how many of those there are.
  const openComment = openPin === null ? null : pinsHere.find((c) => c.id === openPin) || null;
  const openAt =
    openComment && openComment.xPct !== null && openComment.yPx !== null
      ? { xPct: openComment.xPct, yPx: openComment.yPx }
      : null;
  // Not while a comment is being written, and not on the pin whose thread is
  // already open — the preview would be a smaller copy of the card on top of it.
  const hoverPin =
    hovered === null || pending !== null || hovered === openPin
      ? null
      : pinsHere.find((c) => c.id === hovered) || null;
  const hoverAt =
    hoverPin && hoverPin.xPct !== null && hoverPin.yPx !== null
      ? { xPct: hoverPin.xPct, yPx: hoverPin.yPx }
      : null;
  // Where the guest route serves this review's attached images from. Null until
  // a review exists, which is also until there is an attachment to show.
  const filesApi = commentReview ? '/api/review/' + encodeURIComponent(commentReview.token) : '';
  // How tall the picture on screen is, in page pixels. A pin past the end of it
  // was left when the page was longer — flagged rather than hidden, because
  // "this moved" is information, and the comment is still real feedback.
  const shotHeight = pageScale ? Math.round(pinBox.height / pageScale) : 0;
  const pastEnd = (c: CompareComment) => !!shotHeight && (c.yPx as number) > shotHeight;

  /* Each card sits beside its pin, flipped and clamped so it never leaves the
     visible part of the pane — the same rules, from the same module, as the
     review page. They run from layout effects because they need the card's real
     size, which only exists once it is in the document. */
  const placeAgainst = useCallback(
    (card: HTMLElement | null, at: { xPct: number; yPx: number } | null) =>
      placeCard(card, at, {
        layer: pinsRef.current,
        stage: stageRef.current,
        scale: pageScale || 1,
      }),
    [pageScale]
  );

  useLayoutEffect(() => {
    placeAgainst(composerRef.current, pending);
  }, [pending, placeAgainst, pinBox]);

  useLayoutEffect(() => {
    // replyTo is a dependency because opening the reply box makes the card
    // taller, which can push it off the bottom of the view.
    placeAgainst(threadRef.current, openAt);
  }, [openAt, placeAgainst, pinBox, replyTo, openComment?.body]);

  useLayoutEffect(() => {
    placeAgainst(previewRef.current, hoverAt);
  }, [hoverAt, placeAgainst, pinBox, hoverPin?.body]);


  return (
    <AppShell
      active="compare"
      title="Manual QA — design beside the page"
      subtitle="Your design and the built page side by side, to check by hand and pin comments on what you find."
      guide="manual-qa"
      fill
    >
      {/* Two inputs, each labelled, and the token's state under them. There were
          five.

          A Figma token field sat third. It is one credential for the install
          rather than something you choose per run, so it moved to
          Administration → Settings; what is left here is the state of it,
          because a Compare screen that cannot work should say so before the run
          and not after it.

          A Capture select asked, before the first render, whether the page
          should be an iframe or a screenshot — a question Auto already answers
          from response headers, and one only worth revisiting once you have seen
          Auto get it wrong. It moved to the pane header, where that is visible.

          A Width select asked which viewport to test at. That number is not a
          preference: it is whatever the Figma frame was drawn at, and Figma
          reports it. Choosing it by hand mostly meant choosing it wrong — a
          1440 capture against a 1920 design flags every section for a difference
          that is only the width. It now comes from the frame. */}
      <div className="bar">
        <div className="fieldset cmp-figma">
          <label className="fieldset-label" htmlFor="figma">
            Figma share link
          </label>
          <input
            type="url"
            id="figma"
            placeholder="Anyone with link → can view"
            autoComplete="off"
            value={figma}
            onChange={(e) => setFigma(e.target.value)}
          />
        </div>
        <div className="fieldset cmp-page">
          <label className="fieldset-label" htmlFor="page">
            Page URL
          </label>
          <input
            type="url"
            id="page"
            placeholder="https://your-page-url"
            autoComplete="off"
            value={page}
            onChange={(e) => setPage(e.target.value)}
          />
        </div>
        <div className="cmp-go">
          <button id="go" type="button" onClick={onOpen} disabled={opening}>
            {opening ? 'Opening…' : 'Open'}
          </button>
        </div>
        <TokenStatus state={tokenState} />
      </div>

      {/* A results bar sat here, with the pixel-diff verdict, a Show diff toggle
          and an Excel download. All three belonged to the automated comparison,
          which is now the Design Match mode in Automated QA. */}

      <div className={'split' + (dragActive ? ' dragging' : '')} id="split" ref={splitRef}>
        <div className="pane left" id="leftPane" style={leftPct == null ? undefined : { flex: `0 0 ${leftPct}%` }}>
          <div className="phead">
            <span className="tag">Figma design</span>
            <span className="inline-flex items-center gap-2">
              {figmaLink ? (
                <ZoomControl
                  scale={figmaScale}
                  fitted={zoom === 'fit'}
                  onStep={stepZoom}
                  onToggleFit={() => setZoom((z) => (z === 'fit' ? 1 : 'fit'))}
                />
              ) : null}
              <span id="figmaNote">{figmaNote}</span>
            </span>
          </div>
          <div className="stage" id="figmaStage" ref={figmaStageRef}>
            {figmaLink === null ? (
              <div className="placeholder">
                Paste a Figma share link and a page URL, then hit Open.
              </div>
            ) : figmaLink === '' ? (
              <div className="placeholder">No Figma link provided.</div>
            ) : (
              /* Drawn at the frame's own width and scaled down to the pane, so
                 the pane shows the whole design rather than the left-hand slice
                 of it. Same shape as #pageScaler across the divider. The
                 fallback width is for the case fitFigma() leaves alone — no
                 frame width, so nothing to be wide at. */
              <div
                id="figmaScaler"
                ref={figmaScalerRef}
                style={{ width: figmaWidth ? figmaWidth + 'px' : '100%' }}
              >
                <iframe
                  src={figmaEmbedUrl(figmaLink)}
                  style={{ width: '100%', height: '100%' }}
                  allowFullScreen
                />
              </div>
            )}
          </div>
        </div>

        <div
          className={'divider' + (dragActive ? ' drag' : '')}
          id="divider"
          onMouseDown={(e) => {
            dragging.current = true;
            setDragActive(true);
            e.preventDefault();
          }}
        />

        <div className="pane right" id="rightPane">
          <div className="phead">
            <span className="tag">Your page</span>
            <span className="inline-flex items-center gap-2">
              {/* Only where there is something scaled to put a number on. The
                  placeholder, the spinner and the capture-failed message are
                  drawn outside the scaler and a percentage over them would
                  measure nothing. The diff is not excluded: it is inside the
                  scaler now, so it zooms with everything else. */}
              {stage.kind === 'iframe' || stage.kind === 'img' ? (
                <ZoomControl
                  scale={pageScale}
                  fitted={pageZoom === 'fit'}
                  onStep={stepPageZoom}
                  onToggleFit={() => setPageZoom((z) => (z === 'fit' ? 1 : 'fit'))}
                />
              ) : null}
              {phone ? (
                <FitNote framed={framed} shell={shell} onToggle={() => setFitWidth((v) => !v)} />
              ) : null}
              {/* Only once a page has been compared: there is nothing to
                  browse or pin on before that. */}
              {commentPage ? (
                <>
                  {/* `|| showingDiff` was here on both: the switch greyed out
                      while the diff was up, and the note hid behind it. With no
                      diff there is nothing to grey out for. */}
                  <ModeSwitch
                    commenting={commenting}
                    busy={stage.kind === 'spinner'}
                    onChange={setSurface}
                  />
                  <PinCount
                    count={pinsHere.length}
                    elsewhere={pinsElsewhere}
                    review={commentReview}
                  />
                </>
              ) : null}
              <CaptureNote note={note} hide={commenting && stage.kind === 'img'} />
            </span>
          </div>
          <div
            className={'stage' + (commenting && stage.kind === 'img' ? ' commenting' : '')}
            id="pageStage"
            ref={stageRef}
          >
            <PageStage
              stage={stage}
              framed={framed}
              shell={shell}
              scalerRef={scalerRef}
              phoneRef={phoneRef}
              imgRef={imgRef}
              // A screenshot has no height until the blob has decoded, and the
              // layer is sized off the image.
              onPictureLoad={measurePins}
              // Where the picture is, so the layer can be laid exactly over it.
              box={pinBox}
              // Only over the screenshot. The live frame cannot be measured
              // from here and the diff is not the page — see toggleCommenting.
              overlay={
                stage.kind === 'img' ? (
                  <div
                    className={'pins' + (commenting ? '' : ' browsing')}
                    ref={pinsRef}
                    onClick={commenting ? placePin : undefined}
                  >
                    {pinsHere.map((c) => {
                      const stale = pastEnd(c);
                      return (
                        <button
                          type="button"
                          key={c.id}
                          data-cid={c.id}
                          className={
                            'pin' +
                            (c.status === 'resolved' ? ' resolved' : '') +
                            (stale ? ' stale' : '') +
                            (openPin === c.id ? ' on' : '')
                          }
                          aria-label={'Comment ' + numberOf(c) + ' by ' + c.author}
                          style={{
                            left: (c.xPct as number) * 100 + '%',
                            top: Math.round((c.yPx as number) * (pageScale || 1)) + 'px',
                          }}
                          onMouseEnter={() => {
                            if (canHover) startHover(c.id);
                          }}
                          onMouseLeave={endHover}
                          onClick={(e) => {
                            // Never read as a request to put a second pin on
                            // top of this one.
                            e.stopPropagation();
                            endHover();
                            setPending(null);
                            setReplyTo(null);
                            setOpenPin((was) => (was === c.id ? null : c.id));
                          }}
                        >
                          <span>{numberOf(c)}</span>
                        </button>
                      );
                    })}

                    {pending ? (
                      <>
                        <button
                          type="button"
                          className="pin pending"
                          tabIndex={-1}
                          aria-hidden="true"
                          style={{
                            left: pending.xPct * 100 + '%',
                            top: Math.round(pending.yPx * (pageScale || 1)) + 'px',
                          }}
                        >
                          <span>{pinned.length + 1}</span>
                        </button>
                        <CommentComposer
                          ref={composerRef}
                          number={pinned.length + 1}
                          body={newBody}
                          onBody={setNewBody}
                          mentions={newMentions}
                          onMentions={setNewMentions}
                          people={people}
                          labels={labels}
                          label={newLabel}
                          onLabel={setNewLabel}
                          files={newFiles}
                          onPick={(picked) => pickInto(picked, newFiles, setNewFiles)}
                          onRemove={(key) =>
                            setNewFiles((all) => all.filter((f) => f.key !== key))
                          }
                          attachError={attachError}
                          maxFiles={upload?.maxFiles ?? 3}
                          saving={savingPin}
                          onCancel={() => setPending(null)}
                          onSave={savePin}
                        />
                      </>
                    ) : null}

                    {openComment && openAt ? (
                      <CommentThread
                        ref={threadRef}
                        comment={openComment}
                        number={numberOf(openComment)}
                        replies={repliesTo(openComment.id)}
                        api={filesApi}
                        colour={openComment.label ? colourFor(openComment.label) : null}
                        canComment={canComment}
                        people={people}
                        replying={replyTo === openComment.id}
                        onReplyOpen={() => setReplyTo(openComment.id)}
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
                        maxFiles={upload?.maxFiles ?? 3}
                        saving={savingPin}
                        onReplySave={() => saveReply(openComment.id)}
                        onStatus={(to) => setPinStatus(openComment.id, to)}
                        onClose={() => {
                          setOpenPin(null);
                          setReplyTo(null);
                        }}
                      />
                    ) : null}

                    {/* The hover preview, last in the layer and above it in
                        z-order, so when it coincides with an open thread it is
                        the thing on top — which is the one being pointed at. */}
                    {hoverPin && hoverAt ? (
                      <PinPreview
                        ref={previewRef}
                        comment={hoverPin}
                        number={numberOf(hoverPin)}
                        replies={repliesTo(hoverPin.id).length}
                        stale={pastEnd(hoverPin)}
                        colour={hoverPin.label ? colourFor(hoverPin.label) : null}
                      />
                    ) : null}
                  </div>
                ) : null
              }
            />
          </div>
        </div>
      </div>
    </AppShell>
  );
}

// The pane header's Browse ⟷ Comment switch, and the note beside it.
//
// There used to be two controls here: one that said whether the pane held a
// live frame or a screenshot, and one that turned commenting on. They were the
// same decision wearing two hats — commenting needs the picture, so asking for
// it swapped the surface underneath you, and going back to the live frame
// silently switched commenting off. Two buttons, secretly wired together, and
// neither of them saying so.
//
// So they are one switch, and it is the review page's: same widget, same words,
// same throw — see .modesw in comments.css. Browse is the live page, Comment is
// the picture with pins on it. Which surface you are on and whether a click
// leaves a comment stopped being two questions, because they never were.
function ModeSwitch({
  commenting,
  busy,
  onChange,
}: {
  commenting: boolean;
  /** A capture in flight, or the diff up — there is nothing to switch between. */
  busy: boolean;
  onChange: (next: 'browse' | 'comment') => void;
}) {
  const title = busy
    ? 'Waiting for the page'
    : commenting
      ? 'Browse: use your page as a visitor would — links, buttons and all'
      : 'Comment: pin notes onto your page';
  return (
    <button
      type="button"
      className={'modesw' + (commenting ? ' commenting' : '')}
      role="switch"
      aria-checked={commenting}
      aria-label="Comment mode"
      disabled={busy}
      title={title}
      onClick={() => onChange(commenting ? 'browse' : 'comment')}
    >
      <span className="lbl">Browse</span>
      <span className="track">
        <span className="knob" />
      </span>
      <span className="lbl">Comment</span>
    </button>
  );
}

// How much feedback is already on this page. Not a control — there is no list
// in this pane to open — so it is the plain count, and everything it cannot fit
// is in the tooltip: where the comments are kept, and how many were left at a
// width this rendering cannot place them on.
function PinCount({
  count,
  elsewhere,
  review,
}: {
  count: number;
  elsewhere: number;
  review: CompareReviewRef | null;
}) {
  if (!count && !elsewhere) return null;
  const title = [
    elsewhere
      ? `${elsewhere} more ${elsewhere === 1 ? 'comment was' : 'comments were'} left on this page at ` +
        `another width, so ${elsewhere === 1 ? 'it is' : 'they are'} not drawn here: a pin is a ` +
        'distance down the page, and the page is laid out differently at each width.'
      : '',
    review
      ? `Kept with the rest of this page's feedback, under "${review.title}" in Visual feedback.`
      : '',
  ]
    .filter(Boolean)
    .join('\n\n');
  return (
    <span className="mode" title={title || undefined}>
      {count} comment{count === 1 ? '' : 's'}
      {elsewhere ? <span className="opacity-60"> +{elsewhere}</span> : null}
    </span>
  );
}

// What the pane is actually showing, and why. A label rather than a button now:
// the switch above decides the surface, and this says what came of that — which
// of the two ways a live frame is being served, that a capture failed, or that
// one is still being taken.
//
// It matters more than it looks. Only a proxied frame can get past a currency
// or consent pop-up, and a direct one cannot store the answer to either — so
// "live iframe — direct" is the difference between a page you can use and one
// with a modal welded over it.
function CaptureNote({ note, hide }: { note: Note; hide: boolean }) {
  // Nothing to say while the picture is the surface on purpose: the switch has
  // just said so, and "screenshot" underneath it is the same word twice. What
  // is still worth saying — a capture in flight, one that failed, the diff —
  // comes through because none of those is the ordinary Comment state.
  if (hide || !note.text) return null;
  return (
    <span id="pageNote" className={note.cls} title={note.title || ''}>
      {note.text}
    </span>
  );
}

// How big the page is drawn, offered only on a phone compare — the one case
// where there is a real choice to make.
//
// Everywhere else "fill the pane" is simply right: a 1440 design in a 700px
// pane has to shrink to be seen at all. A 388 design does not, and blowing it up
// to fill the pane is what left the two sides at different scales. The shell is
// the default for those, and this is the way back to the old behaviour for
// anyone who wants to read small text rather than compare layouts.
function FitNote({ framed, shell, onToggle }: { framed: boolean; shell: Shell; onToggle: () => void }) {
  // The label names the device when Figma gave us one, the way the capture note
  // beside it names the capture mode. "iPhone 14" also answers the question the
  // shell would otherwise raise — which phone is this meant to be — without
  // spending a second control on it.
  const what = shell.label || 'phone';
  return (
    <button
      type="button"
      onClick={onToggle}
      className={'mode' + HEAD_BTN}
      title={
        framed
          ? `Your page at the size it was designed for, in the ${shell.label || 'device'} ` +
            `Figma previews this design on (${shell.screen}px).\nClick to scale it up to fill the pane instead.`
          : 'Your page scaled up to fill the pane.\nClick to show it at the size it was designed for, in its device shell.'
      }
    >
      {framed ? what : 'fit width'}
      <span aria-hidden="true">⇄</span>
    </button>
  );
}

// Commenting, and how much of it there already is, in the same 12px of header
// as the zoom and the capture mode.
//
// The count is on the control rather than beside it because they answer each
// other: "3 comments" is both what is on the page and the way back to leaving a
// fourth. Before the first one there is nothing to count, and it reads as the
// plain invitation it is.
// How big a pane's content is drawn. One component, used on both sides of the
// divider against separate state.
//
// The percentage is the label and the control at once — same trick as the two
// buttons above, and for the same reason: the pane header is 12px of muted text
// and three sets of chrome in it would read as a toolbar. It shows the scale you
// are at, and clicking it goes to the one you most likely want next, which is
// the other one of Fit and real size.
//
// Stepping past 100% is allowed on purpose. Fit answers "does the layout
// match"; past that is for reading 12px type in the design against 12px type on
// the page, which is where the font and spacing differences the results bar
// counts actually become visible.
function ZoomControl({
  scale,
  fitted,
  onStep,
  onToggleFit,
}: {
  scale: number;
  fitted: boolean;
  onStep: (dir: 1 | -1) => void;
  onToggleFit: () => void;
}) {
  // Nothing measured yet — the first layout pass has not run, so there is no
  // honest number to put here.
  if (!scale) return null;
  const pct = Math.round(scale * 100);
  const step = (dir: 1 | -1) => (e: React.MouseEvent) => {
    e.preventDefault();
    onStep(dir);
  };
  // `pointer-events-none` rather than leaving the disabled button to HEAD_BTN's
  // hover styling: a hover border applies to a disabled button too, and which of
  // the two rules won would come down to the order Tailwind happens to emit its
  // variants in. Taking the button out of hit-testing settles it — no hover, no
  // cursor, no click.
  const stepCls = 'mode' + HEAD_BTN + ' disabled:pointer-events-none disabled:opacity-40';
  return (
    <span className="inline-flex items-center gap-0.5">
      <button
        type="button"
        onClick={step(-1)}
        disabled={scale <= ZOOM_STEPS[0] + 0.005}
        className={stepCls}
        title="Zoom out"
        aria-label="Zoom out"
      >
        −
      </button>
      <button
        type="button"
        onClick={onToggleFit}
        className={'mode' + HEAD_BTN + ' tabular-nums'}
        title={
          fitted
            ? 'The whole design, fitted to the pane.\nClick to show it at the size it was designed at.'
            : 'Click to fit the whole design back into the pane.'
        }
      >
        {pct}%{fitted ? ' fit' : ''}
      </button>
      <button
        type="button"
        onClick={step(1)}
        disabled={scale >= ZOOM_STEPS[ZOOM_STEPS.length - 1] - 0.005}
        className={stepCls}
        title="Zoom in"
        aria-label="Zoom in"
      >
        +
      </button>
    </span>
  );
}

function PageStage({
  stage,
  framed,
  shell,
  scalerRef,
  phoneRef,
  imgRef,
  onPictureLoad,
  box,
  overlay,
}: {
  stage: Stage;
  framed: boolean;
  shell: Shell;
  scalerRef: React.RefObject<HTMLDivElement | null>;
  phoneRef: React.RefObject<HTMLDivElement | null>;
  imgRef: React.RefObject<HTMLImageElement | null>;
  onPictureLoad: () => void;
  /** Where the picture is inside the wrapper, in rendered pixels. */
  box: { left: number; top: number; width: number; height: number };
  /** The pin layer, drawn over the picture. Null wherever pinning cannot work. */
  overlay?: React.ReactNode;
}) {
  // The four states that are not the page itself. None of them belongs in a
  // phone shell: a spinner in a bezel is a device that has not booted, and a
  // capture failure reads as the page having rendered blank.
  switch (stage.kind) {
    case 'placeholder':
      return <div className="placeholder">{stage.text}</div>;
    case 'spinner':
      return <div className="spinner" />;
    case 'error':
      return (
        <div className="placeholder">
          Could not capture this page:
          <br />
          <b>{stage.message}</b>
          <br />
          <br />
          <a className="reopen" href={stage.url} target="_blank" rel="noopener">
            Open it in a new tab ↗
          </a>
        </div>
      );
  }

  // The three that are: live frame, screenshot and diff. All at the compared
  // width, so all through the same scaler and the same shell — switching
  // between them moves nothing in the pane, which is the only way the diff is
  // readable against the page it was taken from.
  //
  // The diff used to be drawn outside the scaler at `width: 100%`. That came to
  // the same thing while the scaler always filled the pane; it does not any
  // more, and it would have been the one view that ignored the phone shell.
  const body =
    stage.kind === 'iframe' ? (
      <>
        {/* No allow-top-navigation in the sandbox list, so a site that tries
              to break out of frames cannot take the tab with it. The rest is
              granted because a page stripped of scripts, forms and storage is
              not the page anyone is comparing against a design.

              allow-same-origin is what lets the site's own scripts use storage
              and cookies. Not what clears the gates — the injected rule only
              touches the DOM and runs under allow-scripts either way — but
              without it every storage access in the page *throws* rather than
              quietly failing, which breaks a shop far more thoroughly than a
              modal does. Granted only when the document is on an origin of its
              own, never when it would share this app's: the site's JavaScript
              would then be able to call this API with a signed-in admin's
              session. The server refuses to mint a proxy link at all unless a
              second origin exists, so `proxied` is exactly that condition.

            A direct frame is left unsandboxed, as it was before — sandboxing
            it would take away the storage its own scripts need and break the
            page in a second way on top of the gate. */}
        <iframe
          src={stage.url}
          style={{ width: stage.width + 'px', border: 0 }}
          referrerPolicy="no-referrer"
          sandbox={
            stage.proxied
              ? 'allow-same-origin allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads'
              : undefined
          }
        />
      </>
    ) : (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        ref={imgRef}
        onLoad={onPictureLoad}
        src={stage.src}
        alt={stage.alt}
        style={{ width: stage.width + 'px', maxWidth: 'none', display: 'block' }}
      />
    );

  // The shell wraps the scaler rather than sitting inside it, so the zoom that
  // sizes the page never touches the bezel around it.
  //
  // Always the same two elements, with only the class changing. Rendering the
  // shell as an extra element that comes and goes looks tidier and is wrong:
  // both are divs in the same position, so on the way back in React recycles the
  // scaler's own node into the wrapper — and `zoom` is set imperatively by
  // fitPage, which React knows nothing about and so does not clear. Measured:
  // toggling fit-width on and off again left `zoom: 1.66667` on the shell, which
  // then scaled the bezel and everything in it. The scaler is the only thing
  // that is ever zoomed, and this is what keeps it that way.
  //
  // The scaler *is* the screen when framed, sized to the device rather than to
  // the page. On an iPhone 14 those differ by 2px — the design is drawn 388 wide
  // and previewed on a 390 phone — and showing the difference is the point: it
  // is the same two pixels of device you can see either side of the design in
  // Figma, and a design that does not fill the phone it was drawn for is worth
  // noticing rather than hiding.
  return (
    <div
      className={framed ? 'phone' : 'pagewrap'}
      ref={phoneRef}
      data-cutout={framed ? shell.cutout || undefined : undefined}
      style={framed ? ({ '--phone-body': shell.body } as React.CSSProperties) : undefined}
    >
      <div id="pageScaler" ref={scalerRef} style={framed ? { width: shell.screen + 'px' } : undefined}>
        {body}
      </div>
      {/* Outside the zoom, and that is the whole arrangement: a marker inside it
          would be 11px at a 41% fit and a card of text unreadable. So the layer
          is laid over the picture at its *rendered* size — measured, because the
          page is drawn four different ways in this pane — and a pin's distance
          down it is multiplied by the scale rather than inheriting it. Exactly
          what the review page does, which is why both can use the same cards. */}
      {overlay ? (
        <div
          className="pinbox"
          style={{ left: box.left, top: box.top, width: box.width, height: box.height }}
        >
          {overlay}
        </div>
      ) : null}
    </div>
  );
}

// A ResultsBar component lived here: the QA issue count, the pixel-mismatch
// verdict, a Show diff toggle and an Excel download. It was the whole of the
// automated comparison’s output, and that comparison is now the Design Match
// mode in Automated QA — performed during a run and exported as a Word
// document. Nothing on this screen reports; it shows, and takes comments.
