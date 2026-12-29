// Turning a name into a face.
//
// Nobody on a review has an uploaded picture — a reviewer is whoever typed
// their name into the identity dialog, and there is nowhere for them to put
// one. So an avatar here is two letters on a coloured disc, and the only thing
// that makes it useful is that the same person is always the same colour.
//
// Its own module because three places need it and none of them should own it:
// the mention picker, the comment list, and the thread.

/** Up to two letters, from the first and last word. "Govind Simul" → GS. */
export function initials(name: string) {
  const words = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return '?';
  // One word gives its first two letters rather than one, so "Govind" is GO
  // and not a lonely G that looks like a bullet.
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return ((words[0][0] || '') + (words[words.length - 1][0] || '')).toUpperCase();
}

/* A palette, picked by name rather than assigned in order.
 *
 * Order would mean a person's colour depends on where they happen to appear in
 * a list — so the same reviewer is teal in the thread and pink in the picker,
 * which defeats the point of colouring them at all. Hashing the name keeps it
 * stable everywhere, across reloads, without storing anything.
 *
 * All dark enough to carry white text, and spaced around the wheel so two
 * people in one thread rarely collide. Deliberately not the status colours:
 * a disc that happens to match "In Progress" would read as a status.
 */
const TINTS = [
  '#0e7490', '#4338ca', '#a21caf', '#b91c1c',
  '#c2410c', '#15803d', '#0f766e', '#6d28d9',
];

export function avatarTint(name: string) {
  const text = String(name || '');
  // djb2, which is plenty for eight buckets and is four lines rather than a
  // dependency. `>>> 0` keeps it unsigned so the modulo cannot come out
  // negative — which would index off the end of the list and yield undefined.
  let hash = 5381;
  for (let i = 0; i < text.length; i++) hash = ((hash << 5) + hash + text.charCodeAt(i)) >>> 0;
  return TINTS[hash % TINTS.length];
}
