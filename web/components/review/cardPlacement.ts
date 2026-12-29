// Put a floating card beside its pin without letting it leave the screen.
//
// Cards sit in the pin layer, which is as tall as the whole page, so "on
// screen" means inside the part of the stage currently scrolled into view — a
// card placed naively next to a pin near the right edge or the bottom of a long
// page would otherwise open somewhere the reader cannot see or reach.
//
// Shared four ways now: the new-comment composer and the thread popover, on the
// review page and in the Compare pane. They have the same problem and had
// better solve it the same way, which is why this is a module rather than a
// closure inside either page.
//
// A plain function taking the elements, because the two pages hold them
// differently — one has a comment panel floating over the stage, the other has
// two panes and no panel — and everything that differs is a parameter.

export interface CardPlacement {
  /** The unscaled pin layer the card lives in. */
  layer: HTMLElement | null;
  /** The scrolling box the card has to stay inside. */
  stage: HTMLElement | null;
  /** How far the page is scaled down, which is what turns a pin's Y into pixels. */
  scale: number;
  /**
   * Something floating over the left of the stage that the card must clear —
   * the review page's comment panel. Null where nothing does.
   */
  blockedBy?: HTMLElement | null;
}

// Clear of the marker rather than touching it. The pin is a rotated square, so
// its real footprint is the diagonal (~37px) and not the 26px it is drawn at —
// a smaller gap leaves the card resting against it.
const GAP = 24;

/** Position `card` next to the pin at `at`. A no-op when either is missing. */
export function placeCard(
  card: HTMLElement | null,
  at: { xPct: number; yPx: number } | null,
  { layer, stage, scale, blockedBy = null }: CardPlacement
) {
  if (!card || !layer || !stage || !at) return;

  const layerW = layer.clientWidth;
  const w = card.offsetWidth;
  const h = card.offsetHeight;
  const px = at.xPct * layerW;
  const py = at.yPx * scale;

  // How much of the left of the stage something else is sitting on. The review
  // page's panel floats over the page rather than beside it, so without this a
  // pin near the left edge opens its card underneath it — measured at x 97–401
  // against a panel covering 0–340, which is most of the card.
  //
  // Read from the element rather than from a constant: it is 340px wide
  // normally and the full width on a narrow screen, and it is not in the
  // document at all when closed. Both are in rendered pixels — the pin overlay
  // is a sibling of the scaled page, not inside it — so the two rectangles can
  // be subtracted directly.
  const blocked = blockedBy
    ? blockedBy.getBoundingClientRect().right - layer.getBoundingClientRect().left
    : 0;

  // Prefer the right of the pin, flip to the left when it would not fit, then
  // clamp — on a narrow stage neither side fits and clamping is all there is.
  let left = px + GAP;
  if (left + w > layerW - 8) left = px - w - GAP;
  const ceiling = layerW - w - 8;
  // Never past the ceiling: on a narrow screen the panel covers everything, and
  // a floor taken literally would push the card off the other side.
  const floor = Math.min(Math.max(8, blocked + 8), Math.max(8, ceiling));
  left = Math.max(floor, Math.min(left, ceiling));

  // Where the layer starts inside the stage's scrolling content. Zero on the
  // review page, where the page being reviewed is the first thing in the stage.
  // Not zero in the Compare pane: the picture sits in a margin, and inside a
  // phone shell it sits in a bezel too — and a card clamped against the stage's
  // scroll position without allowing for that opens a little further down the
  // page than it should, or off the bottom of a short one.
  const layerTop =
    layer.getBoundingClientRect().top - stage.getBoundingClientRect().top + stage.scrollTop;
  const viewTop = stage.scrollTop - layerTop;

  const top = Math.max(viewTop + 8, Math.min(py - 28, viewTop + stage.clientHeight - h - 8));

  card.style.left = Math.round(left) + 'px';
  card.style.top = Math.round(top) + 'px';
}
