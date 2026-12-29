/**
 * Join class names, dropping anything falsy.
 *
 * Utility-first markup means a className is often a dozen classes plus three
 * conditional ones, and the alternative to this is string concatenation with
 * hand-placed spaces — which is how you end up with `rounded-lgborder` in
 * production and no error anywhere to say so.
 *
 * Deliberately not `clsx`: the object and array forms of that API are not used
 * anywhere here, and this is the whole of what is.
 */
export const cx = (...parts: (string | false | null | undefined)[]): string =>
  parts.filter(Boolean).join(' ');
