// Images a reviewer attaches to a comment.
//
// "The hero image is wrong" is a sentence. "The hero image is wrong *and here
// is a screenshot of what I mean*" is feedback somebody can act on without a
// second round trip, which is the whole point of the review page.
//
// ---------------- What makes this the risky file ----------------
//
// Every other write in this app is behind a login. This one is not: the review
// link is the only credential, it is emailed to somebody outside the company,
// and it gets forwarded. So anybody holding it can put bytes on our disk and
// then ask us to serve those bytes back — which is the shape of most of the
// ways a file upload goes wrong.
//
// Three rules keep it boring, and they are all in this file so they can be
// tested without a server:
//
//   1. It must decode as an image, proved by decoding it. Not by trusting the
//      filename, not by trusting Content-Type, and not by sniffing the first
//      two bytes — a file can begin with PNG's magic number and continue with
//      something else entirely.
//
//   2. It is never stored as it arrived. Every upload is re-encoded, so what
//      lands in the database is bytes *we* wrote from a decoded bitmap. A
//      polyglot — a file that is a valid image and also a valid something-else
//      — does not survive that, because the something-else is not part of the
//      bitmap and is not copied forward.
//
//   3. SVG is refused outright. sharp will happily decode it, so it would pass
//      rule 1, and it is the one image format that is a document: it can carry
//      script, and an image served from our own origin runs with our cookies.
//      There is no version of "safe SVG" worth maintaining here.
//
// Re-encoding also strips EXIF, which is not a security rule but matters: a
// client photographing their screen sends us the GPS coordinates of their
// office unless something takes them off.
import sharp from 'sharp';
import { InvalidInput } from './reviews.js';

/* ---------------- Ceilings ----------------
   Sized so a real reviewer never meets them. A screenshot of a 4K monitor is
   comfortably under 5MB, and somebody illustrating one point does not need four
   pictures of it. */

export const MAX_FILE_BYTES = 5 * 1024 * 1024;
export const MAX_FILES = 3;

// The ceiling that actually matters, because the two above are per comment and
// a link can be used all day. Deliberately in the same spirit as
// db.MAX_CAPTURED_PATHS: the cost of one shared review has to be bounded
// however many times anybody clicks.
export const MAX_REVIEW_BYTES = 60 * 1024 * 1024;

// Longest edge. A 2000px picture is more than enough to show what is wrong on a
// page, and it is the difference between a 400KB row and an 8MB one.
export const MAX_DIM = 2000;

// Refuse a decompression bomb before decoding it rather than after. sharp's own
// default is ~268 megapixels, which is far past anything a reviewer sends and
// well into "this request is the attack".
const MAX_INPUT_PIXELS = 40e6;

const MAX_NAME = 120;

// What we are prepared to decode. SVG is absent on purpose — see the note at the
// top. Anything not listed is refused by name rather than attempted, so adding a
// format is a decision somebody makes rather than something sharp does for us.
const READABLE = new Set(['jpeg', 'png', 'webp', 'gif']);

// The same list as MIME types, for a file picker's `accept`. Deliberately not
// derived from SERVABLE below: what a reviewer may *choose* is wider than what
// we store, because everything is re-encoded to PNG or JPEG on the way in. A
// picker built from SERVABLE would refuse a WebP screenshot this module is
// perfectly happy to accept.
export const READABLE_MIMES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

/* ---------------- Input ---------------- */

// Accepts either a data URL (what a FileReader hands the browser) or bare
// base64, because the two are one `split` apart and refusing the wrong one is a
// bug report rather than a defence.
export function decodeUpload(value) {
  const text = String(value ?? '');
  const body = text.startsWith('data:') ? text.slice(text.indexOf(',') + 1) : text;
  if (!body) throw new InvalidInput('That file was empty');

  // Base64 is 4 characters per 3 bytes, so the decoded size is known before
  // decoding. Worth checking first: a 50MB string is 37MB of Buffer we have no
  // intention of keeping.
  if (Math.floor(body.length * 0.75) > MAX_FILE_BYTES) throw tooBig();

  const bytes = Buffer.from(body, 'base64');
  if (!bytes.length) throw new InvalidInput('That file could not be read');
  if (bytes.length > MAX_FILE_BYTES) throw tooBig();
  return bytes;
}

const tooBig = () =>
  new InvalidInput(`Images must be ${Math.round(MAX_FILE_BYTES / (1024 * 1024))}MB or smaller`);

// Only ever displayed, never used as a path — but it is guest input that ends up
// in a filename when somebody saves the picture, so the path separators come out
// regardless.
export function safeName(value, fallback = 'image') {
  const text = String(value ?? '')
    .replace(/[\\/]/g, ' ')
    // Control characters: a filename has no business holding them, and a log
    // line or a terminal would interpret them rather than print them.
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return (text || fallback).slice(0, MAX_NAME);
}

/* ---------------- The one that does the work ---------------- */

/**
 * Decode an upload, prove it is an image, and re-encode it into something we
 * wrote ourselves.
 *
 * PNG when the picture has transparency and JPEG when it does not — a
 * screenshot with a rounded corner keeps it, and a photograph does not pay
 * PNG's size for a gradient. GIF therefore arrives animated and leaves as a
 * still: a frame is what the pin is pointing at, and carrying the animation
 * would mean keeping the original bytes, which is exactly what rule 2 forbids.
 *
 * @returns {Promise<{mime: string, bytes: Buffer, width: number, height: number, name: string}>}
 */
export async function normaliseUpload({ data, name } = {}) {
  const input = decodeUpload(data);

  let meta;
  try {
    meta = await sharp(input, { limitInputPixels: MAX_INPUT_PIXELS }).metadata();
  } catch {
    // Anything sharp cannot open: a text file with a .png extension, a
    // truncated download, a PDF, a zip. One message for all of them — telling a
    // caller *why* their upload failed to parse is telling them how to try
    // again more carefully.
    throw notAnImage();
  }

  if (!READABLE.has(String(meta.format))) throw notAnImage();
  if (!meta.width || !meta.height) throw notAnImage();

  const pipeline = sharp(input, { limitInputPixels: MAX_INPUT_PIXELS })
    // Before the metadata is dropped, not after: orientation lives in EXIF, so
    // stripping it first is how a phone photo ends up on its side.
    .rotate()
    .resize({ width: MAX_DIM, height: MAX_DIM, fit: 'inside', withoutEnlargement: true });

  // sharp does not copy input metadata unless asked, so this is also where EXIF
  // stops being our problem.
  const alpha = !!meta.hasAlpha;
  const out = alpha
    ? await pipeline.png({ compressionLevel: 9 }).toBuffer({ resolveWithObject: true })
    : await pipeline.jpeg({ quality: 82, mozjpeg: true }).toBuffer({ resolveWithObject: true });

  return {
    mime: alpha ? 'image/png' : 'image/jpeg',
    bytes: out.data,
    width: out.info.width,
    height: out.info.height,
    name: safeName(name),
  };
}

const notAnImage = () =>
  new InvalidInput('Attachments must be images — PNG, JPEG, WebP or GIF');

/**
 * Every attachment on one comment, with the counts and the review's storage
 * budget enforced.
 *
 * `usedBytes` is what this review already holds. Checked against the re-encoded
 * size rather than the uploaded one, because the re-encoded size is what we are
 * actually going to keep — and it is usually a good deal smaller, so charging
 * the upload would refuse comments that cost us nothing.
 */
export async function normaliseUploads(list, { usedBytes = 0 } = {}) {
  const items = Array.isArray(list) ? list.filter(Boolean) : [];
  if (!items.length) return [];
  if (items.length > MAX_FILES) {
    throw new InvalidInput(`Up to ${MAX_FILES} images can be attached to one comment`);
  }

  const out = [];
  let running = Number(usedBytes) || 0;
  for (const item of items) {
    const file = await normaliseUpload(item);
    running += file.bytes.length;
    if (running > MAX_REVIEW_BYTES) {
      throw new InvalidInput(
        'This review has reached its limit for attached images. You can still comment without one.'
      );
    }
    out.push(file);
  }
  return out;
}

/* ---------------- The guest's view ---------------- */

// An allow-list, for the same reason publicReview() in lib/reviews.js is one: a
// column added to this table later must not reach an unauthenticated endpoint
// by accident. `bytes` especially — the picture is fetched from its own route,
// not carried inside a JSON payload that also lists every other comment.
export function publicFile(row) {
  return {
    id: row.id,
    mime: row.mime,
    width: row.width,
    height: row.height,
    name: row.name,
  };
}

// What may be served back. The stored mime came from this module and is one of
// two values, but it is read out of the database before it reaches a response
// header, and a header built from stored text is worth checking on the way out.
export const SERVABLE = new Set(['image/png', 'image/jpeg']);
