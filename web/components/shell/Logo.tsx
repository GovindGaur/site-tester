// The Simul Digital mark, from white-logo-text.svg.
//
// Two things about that file are worth recording, because they are not obvious
// from looking at it:
//
//   1. It is a lockup — a chevron mark *and* a "Simul" wordmark. The mark's
//      geometry sits at negative x (-43.6 to -14.2) while the wordmark sits at
//      0 to 95, and the file declares `viewBox="0 0 95 58"`. So the mark is
//      outside its own viewBox and renders as nothing. The clipPath in the file
//      (`m-44 0h139v57.31h-139z`) is the giveaway: it spans the full 139 units
//      the artwork actually occupies. The viewBox below is corrected to frame
//      the mark, which is why the paths keep their original negative
//      coordinates rather than being shifted to zero — untouched path data is
//      easier to check against the source file than re-based data would be.
//
//   2. Only the mark is used. The sidebar pairs it with the words "Simul
//      Digital", and the file's wordmark reads "Simul" alone, so drawing both
//      would say the name twice. The mark is also the only half that survives
//      the 68px collapsed rail.
//
// `currentColor` rather than the file's hard-coded #ffffff, so the mark takes
// the colour of whatever it sits in — white on the sidebar today, and correct
// without an edit if that ever moves onto a light background.

export function Logo({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="-44 0 30 57.31"
      fill="currentColor"
      role="img"
      aria-label="Simul Digital"
    >
      <path d="m-27.5 21l-16.1-10v5.5l9.7 6-10.1 16.2 29.8 18.6v-5.5l-23.4-14.6z" />
      <path d="m-24.8 34.3l10.1-16.3-28.9-18v5.5l22.5 14-10.1 16.2 17 10.7v-5.6z" />
    </svg>
  );
}
