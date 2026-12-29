// The Simul Digital lockup.
//
// It started as markup inside AppShell's sidebar and is a component because the
// signed-out pages need the same thing. Those two were drifting in the worst
// way — /login opened on "🔍 Site Tester", a name and an emoji that appear
// nowhere else in the app, so the first screen anyone saw was the only screen
// not wearing the brand.
//
// What draws it now is the brand animation itself, byte-for-byte the file it
// was delivered as: web/public/brand/simul-qa.gif. Nothing re-encodes it and
// nothing crops it — the framing below is CSS over the untouched file.
//
// Why it has to be the whole lockup, rather than the chevron alone on a tile:
// the animation assembles *through* the mark's own space. Measured across all
// 240 frames, the mark occupies x220-303, y279-435, and the text that sweeps in
// leaves it exactly zero clear pixels to its left, right and bottom. The widest
// text-free box around the mark is 84x436, and a square big enough to hold the
// mark needs at least 157 across. So there is no crop that isolates the chevron
// — the mark and the words are one picture, and the lockup replaces the tile
// and the two lines of type that used to sit beside it.
//
// The framing numbers: content spans x201-599, y278-500 across every frame, so
// 86% of the 800x800 source is empty background. Showing it unframed would put
// a tiny lockup in a large black square. The window below is that content plus
// a 30px margin — x171-629, y248-530 — which is what background-size and
// background-position resolve to. They are derived, not eyeballed:
//   size     = 800/459           = 174.29%
//   position = 171/(800-459),  248/(800-283)
// Re-derive them if the source artwork ever changes; nothing else here depends
// on the GIF's internal geometry.

import { cx } from '@/lib/cx';
import { Logo } from './Logo';

/** The window onto the source, in its own 800x800 pixels. See above. */
const FRAME = {
  aspectRatio: '459 / 283',
  backgroundImage: 'url(/brand/simul-qa.gif)',
  backgroundSize: '174.29%',
  backgroundPosition: '50.15% 47.97%',
} as const;

export function Brand({
  tone = 'dark',
  className,
}: {
  /** 'dark' for the sidebar, 'light' for a white card. */
  tone?: 'dark' | 'light';
  className?: string;
}) {
  return (
    <span
      className={cx(
        'flex min-w-0 items-center',
        // Centred on the signed-out cards, left in the sidebar. `tone` already
        // means "which background is this standing on", and light is only ever
        // the /login, /setup and /reset-password card — so centring on it keeps
        // those three together rather than letting /login drift off alone,
        // which is the drift this component exists to stop.
        tone === 'light' && 'justify-center',
        className
      )}
    >
      {/* An animated GIF cannot be paused by CSS, so reduced motion gets a
          different element rather than a stilled version of this one. This is
          the only place the brand animates; everything else about the lockup is
          in the file. */}
      <span
        role="img"
        aria-label="Simul Digital — Automated QA Engine"
        style={FRAME}
        className={cx(
          'block w-full max-w-[180px] min-w-0 rounded-xl bg-brand-dark bg-no-repeat motion-reduce:hidden',
          // On a white card the black panel needs an edge, or it reads as a
          // hole punched in the card. On the sidebar it is already sitting on
          // near-black and a border would only draw a box around nothing.
          tone === 'light' && 'ring-1 ring-neutral-900/10'
        )}
      />

      {/* Reduced motion: the same mark, held still, with the words as real type
          rather than pixels. Both colours are the brand tokens now rather than
          the literals lifted off the animation: --color-brand-dark *is* the
          GIF's ground, and --color-brand-accent is the site's own #c2ff85,
          which the GIF's lime sits within a shade of. The two never appear
          together — this element and the animation above swap. */}
      <span className="hidden min-w-0 items-center gap-3 motion-reduce:flex">
        <span className="block size-9 shrink-0 overflow-hidden rounded-xl bg-brand-dark">
          <span className="flex size-full items-center justify-center">
            <Logo className="h-[22px] w-auto text-brand-accent" />
          </span>
        </span>
        <span className="min-w-0">
          <b
            className={cx(
              'block truncate text-base font-bold tracking-tight',
              tone === 'dark' ? 'text-white' : 'text-neutral-900'
            )}
          >
            Simul Digital
          </b>
          <small
            className={cx(
              '-mt-0.5 block truncate text-[10px] font-semibold tracking-wider uppercase',
              tone === 'dark' ? 'text-brand-accent' : 'text-lime-800'
            )}
          >
            Automated QA Engine
          </small>
        </span>
      </span>
    </span>
  );
}
