// Which shape stands for which width.
//
// Its own module because both halves of the review page need it and neither may
// import the other: ReviewPage draws the width switcher in the bar, the comment
// list marks each card with the width it was left at, and ReviewPage is what
// renders the list — so keeping the map in either one makes a cycle.
//
// Keyed by the server's device keys (lib/reviews.js DEVICES), so a width added
// there without an icon here still renders — every reader falls back to the
// monitor rather than drawing nothing.

import type { IconName } from '@/components/shell/Icons';

export const DEVICE_ICONS: Record<string, IconName> = {
  wide: 'wide',
  desktop: 'monitor',
  tablet: 'tablet',
  phone: 'phone',
};

export const deviceIcon = (key: string | null | undefined): IconName =>
  (key && DEVICE_ICONS[key]) || 'monitor';
