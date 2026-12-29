// What a pixel mismatch percentage is actually measuring on a long page.
//
// pixelmatch compares (x,y) against (x,y). A built page sits higher or lower
// than the frame as it goes down — legitimately, because it carries more content
// in some places and less in others — and that offset accumulates. Measured on a
// real case study: 21px of drift at the top, 793px at the bottom, and a
// whole-page mismatch of 40.02% on a page verified as correct by hand.
//
// The size of that effect, measured by comparing a page against a copy of
// ITSELF, shifted:
//
//     0px -> 0.0%    100px -> 23.9%    400px -> 46.3%    800px -> 59.2%
//
// So a large whole-page number says almost nothing on its own. These pin the
// behaviour that followed: the top of the page, where nothing has drifted yet,
// is measured separately and is what gets judged.
import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { diffImages } from '../lib/visualdiff.js';

const W = 400;

// A striped image, so a vertical shift genuinely changes pixels.
async function striped(height, { shift = 0, band = 40 } = {}) {
  const raw = Buffer.alloc(W * height * 4);
  for (let y = 0; y < height; y++) {
    const on = Math.floor((y + shift) / band) % 2 === 0;
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      raw[i] = on ? 240 : 10;
      raw[i + 1] = on ? 240 : 10;
      raw[i + 2] = on ? 240 : 10;
      raw[i + 3] = 255;
    }
  }
  return sharp(raw, { raw: { width: W, height, channels: 4 } }).png().toBuffer();
}

test('a short comparison is judged whole, with no fold split', async () => {
  const a = await striped(800);
  const d = await diffImages(a, a, { width: W });
  assert.equal(d.longPage, false, 'under two screenfuls there is no drift to speak of');
  assert.equal(d.mismatch, 0);
  assert.equal(d.mismatchTop, 0);
});

test('a long comparison reports the top of the page separately', async () => {
  const a = await striped(5000);
  const d = await diffImages(a, a, { width: W });
  assert.equal(d.longPage, true);
  assert.ok(d.topHeight > 0 && d.topHeight <= 1080, `topHeight was ${d.topHeight}`);
  assert.equal(d.mismatch, 0, 'identical images still match everywhere');
  assert.equal(d.mismatchTop, 0);
});

test('drift below the fold moves the whole-page figure but not the top one', async () => {
  // Identical above the fold, shifted below it — exactly the shape of a page
  // that is built correctly but accumulates vertical drift as it goes.
  const H = 5000;
  const top = 1080;
  const base = await striped(H);
  const drifted = await sharp(
    Buffer.concat([
      await sharp(await striped(H)).extract({ left: 0, top: 0, width: W, height: top }).raw().toBuffer(),
      await sharp(await striped(H, { shift: 20 }))
        .extract({ left: 0, top, width: W, height: H - top })
        .raw()
        .toBuffer(),
    ]),
    { raw: { width: W, height: H, channels: 4 } }
  )
    .png()
    .toBuffer();

  const d = await diffImages(base, drifted, { width: W });
  assert.equal(d.longPage, true);
  assert.equal(d.mismatchTop, 0, 'the top is identical and must report so');
  assert.ok(d.mismatch > 0.3, `whole page should be dominated by the drift, got ${d.mismatch}`);
  // Which is the whole point: the two numbers disagree, and the top one is the
  // one that answers "does this page match the design".
  assert.ok(d.mismatch > d.mismatchTop);
});
