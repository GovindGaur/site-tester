'use client';

// Evidence screenshot lightbox.
//
// The thumbnail is 300px so a long issue list stays readable; the full image
// opens over the page rather than in a new tab, so you keep your place in the
// dashboard and the tab you were reading.
//
// In the hand-written version this was one delegated listener on `document`,
// because the issue list was re-rendered from strings on a timer and a listener
// bound to each image would have been lost every time. React keeps the handlers
// attached across re-renders, so <Evidence> can call open() directly and the
// only thing left at the document level is the Escape key.

import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';

/**
 * How to show it.
 *
 * Nothing, for an ordinary picture: scaled down until it fits, which is what
 * every caller wanted while the only caller was an evidence screenshot.
 *
 * `full` is for the one that is not ordinary — a whole-page capture, 1440 wide
 * and six thousand tall. Fitting that to the window makes a 200px-wide ribbon
 * nobody can read, so it is shown at its own size in a frame that scrolls, and
 * `at` says which part of it to open on.
 */
export interface ShotOptions {
  full?: boolean;
  /** A point in image pixels to centre the frame on, and mark. */
  at?: { x: number; y: number } | null;
  /** Drawn inside the marker — the pin's number, so it matches the page. */
  badge?: string | null;
  /** The marker's colour. Defaults to the accent when not given. */
  tint?: string | null;
}

interface LightboxValue {
  open: (src: string, alt: string, options?: ShotOptions) => void;
  /**
   * Whether a provider is actually above this caller. A component that can be
   * rendered on a page without one — Thumbs is, it is on the dashboard as well
   * as here — has to know, or its click handler silently does nothing and the
   * picture becomes unopenable. False from the default context below.
   */
  available: boolean;
}

const LightboxContext = createContext<LightboxValue>({ open: () => {}, available: false });

export const useLightbox = () => useContext(LightboxContext);

interface Shot extends ShotOptions {
  src: string;
  alt: string;
}

export function LightboxProvider({ children }: { children: React.ReactNode }) {
  const [shot, setShot] = useState<Shot | null>(null);

  const open = useCallback(
    (src: string, alt: string, options: ShotOptions = {}) => setShot({ src, alt, ...options }),
    []
  );
  const close = useCallback(() => setShot(null), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [close]);

  // Stop the page behind scrolling while the overlay is up.
  useEffect(() => {
    if (!shot) return;
    document.body.style.setProperty('overflow', 'hidden');
    return () => {
      document.body.style.removeProperty('overflow');
    };
  }, [shot]);

  return (
    <LightboxContext.Provider value={{ open, available: true }}>
      {children}
      {shot ? <Overlay shot={shot} onClose={close} /> : null}
    </LightboxContext.Provider>
  );
}

function Overlay({ shot, onClose }: { shot: Shot; onClose: () => void }) {
  if (shot.full) return <FullOverlay shot={shot} onClose={onClose} />;
  return (
    // A dialog rather than a bare div, so assistive tech announces it as one.
    // Anywhere except the picture itself closes it: the backdrop, the wrapper's
    // edge, or the ✕.
    <div
      className="evd-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={shot.alt || 'Screenshot, full size'}
      onClick={onClose}
    >
      {/* The image and its close button share a wrapper sized to the image, so
          the ✕ sits on the picture's own corner. Anchored to the viewport
          instead it ends up stranded in empty space, reading as part of the
          page behind. */}
      <div className="evd-lightbox-inner" onClick={onClose}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={shot.src} alt={shot.alt} onClick={(e) => e.stopPropagation()} />
        <button
          type="button"
          className="evd-lightbox-close"
          aria-label="Close"
          autoFocus
          onClick={onClose}
        >
          ✕
        </button>
      </div>
    </div>
  );
}

/* ---------------- A whole page, at its own size ----------------
   The other overlay's one rule — shrink until it fits — is what makes it
   useless here. A review capture is as tall as the page it took a picture of,
   so fitting it to the window turns a shop's home page into a 200px ribbon of
   grey. This one keeps the pixels and moves the window instead.

   Scrolled to `at` on open rather than to the top: the reason anybody clicked
   was to see one spot, and a six-thousand-pixel scroll to find it is the same
   as not showing it. The spot is marked as well as centred, because a crop of
   an unfamiliar page does not say which part of itself you came for. */
function FullOverlay({ shot, onClose }: { shot: Shot; onClose: () => void }) {
  const wrap = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLDivElement>(null);

  // Two jobs, both needing the image's real size, so both wait for its load
  // rather than for mount: until it has decoded, `naturalWidth` is 0 and the
  // frame has nothing to scroll.
  const fit = (e: React.SyntheticEvent<HTMLImageElement>) => {
    const img = e.currentTarget;
    const box = frame.current;
    const outer = wrap.current;
    if (!box || !outer) return;

    // Shrink the frame to the picture. It is capped at the window, never
    // stretched to it: a 1440-wide capture in a 1900-wide window left 460px of
    // empty white down one side, with a scrollbar next to it implying there was
    // something over there to scroll to.
    outer.style.width = Math.min(img.naturalWidth, window.innerWidth * 0.96) + 'px';
    outer.style.height = Math.min(img.naturalHeight, window.innerHeight * 0.92) + 'px';

    // After the resize, not before — the offsets below are measured against
    // the frame, and it has just changed size.
    if (shot.at) {
      box.scrollTo({
        left: shot.at.x - box.clientWidth / 2,
        top: shot.at.y - box.clientHeight / 2,
      });
    }
  };

  return (
    <div
      className="evd-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={shot.alt || 'Page capture'}
      onClick={onClose}
    >
      {/* `evd-full`, not `full`. review.css already owns a `.full` — the
          "Review unavailable" panel — and it is `flex: 1; padding: 40px`, so
          on the review page the plain name stretched this wrapper to the whole
          window and inset its contents by 40px. That is where the empty white
          column beside the capture came from: the frame was 1824px wide for a
          1440px picture, with a scrollbar implying there was more to see. */}
      <div className="evd-lightbox-inner evd-full" ref={wrap} onClick={onClose}>
        {/* The frame swallows the click that would close the overlay, so
            dragging a scrollbar or flicking a trackpad inside the picture does
            not dismiss it. The backdrop around it still closes, as does ✕. */}
        <div className="evd-lightbox-scroll" ref={frame} onClick={(e) => e.stopPropagation()}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={shot.src} alt={shot.alt} onLoad={fit} />
          {shot.at ? (
            <span
              className="evd-lightbox-spot"
              style={{
                left: shot.at.x,
                top: shot.at.y,
                ...(shot.tint ? { ['--spot' as string]: shot.tint } : {}),
              }}
              aria-hidden="true"
            >
              {/* Two rings and a disc. One dot was findable only if you already
                  knew where to look — which, on a six-thousand-pixel page you
                  have just been dropped into the middle of, nobody does. The
                  halo is what the eye lands on; the number is what says which
                  comment this is, matching the pin and the card. */}
              <span className="halo" />
              {shot.badge ? <span className="num">{shot.badge}</span> : null}
            </span>
          ) : null}
        </div>
        <button
          type="button"
          className="evd-lightbox-close"
          aria-label="Close"
          autoFocus
          onClick={onClose}
        >
          ✕
        </button>
      </div>
    </div>
  );
}
