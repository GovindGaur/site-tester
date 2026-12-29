// Images attached to a review comment. This is the only route in the app where
// somebody with no account can put bytes on our disk, so the tests here are
// almost entirely about refusing things: files that are not images, files that
// are images and also something else, files large enough to be the attack, and
// the one image format that is a document.
//
// Fixtures are generated rather than committed. A binary in the repo is a thing
// nobody can read in a diff, and sharp is already a dependency — so the tests
// build exactly the picture each case needs and stay legible.
import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import {
  decodeUpload,
  safeName,
  normaliseUpload,
  normaliseUploads,
  publicFile,
  SERVABLE,
  MAX_FILE_BYTES,
  MAX_FILES,
  MAX_REVIEW_BYTES,
  MAX_DIM,
} from '../lib/attachments.js';
import { InvalidInput } from '../lib/reviews.js';

/* ---------------- Fixtures ---------------- */

const solid = (w, h, channels = 3) =>
  sharp({
    create: { width: w, height: h, channels, background: { r: 200, g: 60, b: 60, alpha: 1 } },
  });

const png = (w = 40, h = 30) => solid(w, h, 4).png().toBuffer();
const jpeg = (w = 40, h = 30) => solid(w, h, 3).jpeg().toBuffer();
const b64 = (buf) => buf.toString('base64');
const dataUrl = (buf, mime = 'image/png') => `data:${mime};base64,${b64(buf)}`;

const rejects = async (fn, match) => {
  await assert.rejects(fn, (err) => {
    assert.ok(err instanceof InvalidInput, `expected InvalidInput, got ${err.constructor.name}`);
    if (match) assert.match(err.message, match);
    return true;
  });
};

/* ---------------- Decoding the upload ---------------- */

test('a data URL and bare base64 decode to the same bytes', async () => {
  const buf = await png();
  assert.deepEqual(decodeUpload(dataUrl(buf)), buf);
  assert.deepEqual(decodeUpload(b64(buf)), buf);
});

test('an empty upload is refused rather than stored as nothing', () => {
  assert.throws(() => decodeUpload(''), InvalidInput);
  assert.throws(() => decodeUpload('data:image/png;base64,'), InvalidInput);
});

test('an oversize upload is refused from its length, before it is decoded', () => {
  // Base64 of something comfortably past the cap. The point is that this costs
  // no Buffer allocation of the decoded size — the string length settles it.
  const huge = 'A'.repeat(Math.ceil((MAX_FILE_BYTES + 1024 * 1024) / 0.75));
  assert.throws(() => decodeUpload(huge), (err) => {
    assert.ok(err instanceof InvalidInput);
    assert.match(err.message, /MB or smaller/);
    return true;
  });
});

/* ---------------- Proving it is an image ---------------- */

test('a PNG with transparency is kept as a PNG', async () => {
  const file = await normaliseUpload({ data: dataUrl(await png()), name: 'shot.png' });
  assert.equal(file.mime, 'image/png');
  assert.equal(file.width, 40);
  assert.equal(file.height, 30);
  assert.ok(file.bytes.length > 0);
});

test('a photograph with no alpha comes back as a JPEG', async () => {
  const file = await normaliseUpload({ data: dataUrl(await jpeg(), 'image/jpeg'), name: 'p.jpg' });
  assert.equal(file.mime, 'image/jpeg');
  assert.equal(file.width, 40);
});

test('every stored mime is one this app will serve back', async () => {
  for (const buf of [await png(), await jpeg()]) {
    const file = await normaliseUpload({ data: b64(buf) });
    assert.ok(SERVABLE.has(file.mime), `${file.mime} is stored but not servable`);
  }
});

test('a text file called an image is refused', async () => {
  const notAnImage = Buffer.from('<?php system($_GET["c"]); ?>', 'utf8');
  await rejects(() => normaliseUpload({ data: b64(notAnImage), name: 'shot.png' }), /must be images/);
});

test('a file that merely begins with PNG magic bytes is refused', async () => {
  // Sniffing the first bytes would pass this. Decoding it does not, which is
  // why the check is a decode.
  const fake = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from('not actually a png, just wearing its hat'.repeat(4), 'utf8'),
  ]);
  await rejects(() => normaliseUpload({ data: b64(fake) }), /must be images/);
});

test('SVG is refused even though sharp can decode it', async () => {
  // The whole reason this case exists: an SVG is a document that can carry
  // script, and it is served from our own origin.
  const svg = Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30">' +
      '<script>fetch("/api/reviews")</script><rect width="40" height="30"/></svg>',
    'utf8'
  );
  await rejects(() => normaliseUpload({ data: b64(svg), name: 'x.svg' }), /must be images/);
});

test('a truncated image is refused rather than half-decoded', async () => {
  const buf = await png(200, 200);
  await rejects(() => normaliseUpload({ data: b64(buf.subarray(0, 60)) }), /must be images/);
});

/* ---------------- What re-encoding is for ---------------- */

test('a picture larger than the cap is brought down to it, keeping its shape', async () => {
  const wide = await solid(MAX_DIM + 1200, (MAX_DIM + 1200) / 2, 3).jpeg().toBuffer();
  const file = await normaliseUpload({ data: b64(wide) });
  assert.equal(file.width, MAX_DIM);
  assert.equal(file.height, MAX_DIM / 2);
});

test('a picture already inside the cap is not enlarged to it', async () => {
  const file = await normaliseUpload({ data: b64(await jpeg(120, 90)) });
  assert.equal(file.width, 120);
  assert.equal(file.height, 90);
});

test('EXIF is stripped, so a photo does not carry where it was taken', async () => {
  const withExif = await solid(60, 40, 3)
    .withExif({ IFD0: { Copyright: 'someone', Software: 'a camera' }, GPS: {} })
    .jpeg()
    .toBuffer();
  // Sanity: the fixture really does carry EXIF going in.
  assert.ok((await sharp(withExif).metadata()).exif, 'fixture has no EXIF to strip');

  const file = await normaliseUpload({ data: b64(withExif) });
  assert.equal((await sharp(file.bytes).metadata()).exif, undefined);
});

test('the stored bytes are ours, not the ones that were uploaded', async () => {
  // A polyglot: a real image with a payload appended. Whatever is trailing is
  // not part of the bitmap, so it cannot survive a decode and re-encode.
  const real = await jpeg(80, 60);
  const payload = Buffer.from('<?php system($_GET["c"]); ?>', 'utf8');
  const polyglot = Buffer.concat([real, payload]);

  const file = await normaliseUpload({ data: b64(polyglot) });
  assert.equal(file.mime, 'image/jpeg');
  assert.ok(!file.bytes.includes(payload), 'the appended payload survived re-encoding');
});

/* ---------------- Names ---------------- */

test('a filename loses its path separators and control characters', () => {
  assert.equal(safeName('../../etc/passwd'), '.. .. etc passwd');
  assert.equal(safeName('a\u0000b\u001fc.png'), 'abc.png');
  assert.equal(safeName('  spaced   out.png  '), 'spaced out.png');
});

test('a missing filename falls back rather than being empty', () => {
  assert.equal(safeName(''), 'image');
  assert.equal(safeName(null), 'image');
  assert.equal(safeName('///'), 'image');
});

test('a very long filename is cut rather than refused', () => {
  assert.ok(safeName('x'.repeat(400)).length <= 120);
});

/* ---------------- Ceilings across a whole comment ---------------- */

test('no attachments is the ordinary case and costs nothing', async () => {
  assert.deepEqual(await normaliseUploads(undefined), []);
  assert.deepEqual(await normaliseUploads([]), []);
  assert.deepEqual(await normaliseUploads(null), []);
});

test('more images than one comment may carry are refused', async () => {
  const one = { data: b64(await png(20, 20)) };
  const many = Array.from({ length: MAX_FILES + 1 }, () => one);
  await rejects(() => normaliseUploads(many), /Up to 3 images/);
});

test('exactly the limit is allowed', async () => {
  const one = { data: b64(await png(20, 20)) };
  const files = await normaliseUploads(Array.from({ length: MAX_FILES }, () => one));
  assert.equal(files.length, MAX_FILES);
});

test("a review that has used its storage refuses another image, and says so", async () => {
  const one = { data: b64(await png(20, 20)) };
  await rejects(
    () => normaliseUploads([one], { usedBytes: MAX_REVIEW_BYTES }),
    /reached its limit/
  );
});

test('the review budget is charged what is stored, not what was uploaded', async () => {
  // A picture well past the dimension cap shrinks a great deal on the way in.
  // Charging the upload would refuse comments that cost almost nothing.
  const big = await solid(MAX_DIM + 1500, MAX_DIM + 1500, 3).jpeg({ quality: 100 }).toBuffer();
  const [file] = await normaliseUploads([{ data: b64(big) }]);
  assert.ok(file.bytes.length < big.length, 'the stored image is not smaller than the upload');

  // Sitting just under the ceiling by the stored size, it still fits.
  const files = await normaliseUploads([{ data: b64(big) }], {
    usedBytes: MAX_REVIEW_BYTES - file.bytes.length - 1024,
  });
  assert.equal(files.length, 1);
});

/* ---------------- What a guest is told ---------------- */

test('the public shape of a file never carries its bytes', () => {
  const shown = publicFile({
    id: 7,
    comment_id: 3,
    mime: 'image/png',
    bytes: Buffer.from('secret'),
    width: 40,
    height: 30,
    name: 'shot.png',
    created_at: '2026-01-01T00:00:00.000Z',
  });
  assert.deepEqual(shown, { id: 7, mime: 'image/png', width: 40, height: 30, name: 'shot.png' });
  assert.equal('bytes' in shown, false);
  assert.equal('comment_id' in shown, false);
});
