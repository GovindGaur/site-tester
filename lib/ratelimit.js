// A fixed-window counter, shared by the guest comment cap (lib/reviews.js) and
// the reviewer code limits (lib/reviewers.js). Each caller keeps its own Map, so
// the windows and ceilings stay theirs.

/**
 * Charge one use to `key` in `buckets`: allowed until `max` uses fall inside
 * `windowMs` of the first, then refused until that window has passed.
 *
 * @param {Map<string, {count: number, first: number}>} buckets
 * @returns {{allowed: boolean, retryAfterSec: number}}
 */
export function takeFixedWindow(buckets, key, windowMs, max, now) {
  let b = buckets.get(key);
  if (!b || now - b.first > windowMs) {
    b = { count: 0, first: now };
    buckets.set(key, b);
  }
  if (b.count >= max) {
    return { allowed: false, retryAfterSec: Math.ceil((b.first + windowMs - now) / 1000) };
  }
  b.count++;
  return { allowed: true, retryAfterSec: 0 };
}
