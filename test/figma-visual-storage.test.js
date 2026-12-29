// Getting a Figma comparison into a run's stored results without wrecking the
// database.
//
// A comparison holds full-page renders — the design, the page, the diff, and a
// crop per flagged section. The Compare screen keeps those in a memory cache
// that evicts on total bytes and is explicitly sized in hundreds of megabytes. A
// Design Match run puts them somewhere with no such escape: inside `results`,
// which is JSON.stringify'd, gzipped and kept for the newest few runs of a site.
//
// Two mistakes there are invisible until the database has quietly grown by
// orders of magnitude, and neither would fail any other test:
//
//   1. Storing Buffers. JSON turns a Buffer into {"type":"Buffer","data":[…]} —
//      one decimal number per byte, several times larger than the image itself,
//      and gzip cannot undo it because the bytes are now text.
//   2. Storing originals. The report never displays these above 520px, so the
//      rest is detail nobody sees, paid for on every run.
//
// The third, subtler one is a `data:` prefix: buildWorkbook hands whatever it is
// given to ExcelJS after `.toString('base64')`, which does nothing to a String —
// so a prefixed value reaches the embed with `data:image/png;base64,` attached
// and the picture silently fails to appear.
import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { shrinkVisualForStorage } from '../lib/figmacompare.js';
import { buildWorkbook } from '../lib/report.js';

/** A stand-in for a full-page render, at a width no report displays. */
const render = (width = 1920, height = 2400) =>
  sharp({ create: { width, height, channels: 3, background: { r: 200, g: 40, b: 90 } } })
    .png()
    .toBuffer();

const sampleVisual = async (png) => ({
  figmaUrl: 'https://www.figma.com/design/abc/X',
  pageUrl: 'https://example.com/page',
  width: 1200,
  height: 800,
  captureWidth: 1200,
  frameWidth: 1200,
  mismatch: 0.08,
  changed: 10,
  total: 100,
  figmaPng: png,
  pagePng: png,
  diffPng: png,
  sections: {
    rows: [
      {
        index: 0,
        pageLabel: 'Hero',
        figmaName: 'Hero',
        heightPage: 500,
        heightFigma: 450,
        heightPct: 11,
        gapPage: 0,
        gapFigma: 0,
        gapDiff: 0,
        flags: ['height'],
        description: 'Taller than drawn',
        annotatedPng: png,
        annotatedW: 480,
        annotatedH: 300,
      },
    ],
  },
});

test('images are stored as bare base64, never as Buffers', async () => {
  const stored = await shrinkVisualForStorage(await sampleVisual(await render()));

  for (const [name, value] of [
    ['figmaPng', stored.figmaPng],
    ['pagePng', stored.pagePng],
    ['diffPng', stored.diffPng],
    ['annotatedPng', stored.sections.rows[0].annotatedPng],
  ]) {
    assert.equal(typeof value, 'string', `${name} is a string`);
    assert.ok(!Buffer.isBuffer(value), `${name} is not a Buffer`);
    assert.ok(!value.startsWith('data:'), `${name} carries no data: prefix`);
  }
});

test('storing costs a fraction of what the originals would', async () => {
  const visual = await sampleVisual(await render());
  const asBuffers = Buffer.byteLength(JSON.stringify(visual));
  const stored = Buffer.byteLength(JSON.stringify(await shrinkVisualForStorage(visual)));

  // A loose bound on purpose. The exact ratio depends on the image, and pinning
  // it would fail on a change to the sample rather than on a regression. What
  // matters is that the two are not the same order of magnitude — if someone
  // removes the downscale or the base64, this is what says so.
  assert.ok(stored * 4 < asBuffers, `stored ${stored} vs ${asBuffers} as Buffers`);
});

test('a wide render is scaled down, a small one is left alone', async () => {
  const wide = await shrinkVisualForStorage(await sampleVisual(await render(1920, 2400)));
  const wideW = (await sharp(Buffer.from(wide.figmaPng, 'base64')).metadata()).width;
  assert.ok(wideW < 1920, 'scaled below the original');
  assert.ok(wideW >= 520, 'still at least what the report displays');

  // Never upscaled: enlarging costs bytes and adds nothing.
  const narrow = await shrinkVisualForStorage(await sampleVisual(await render(600, 400)));
  const narrowW = (await sharp(Buffer.from(narrow.figmaPng, 'base64')).metadata()).width;
  assert.equal(narrowW, 600);
});

test('the stored shape still builds both Figma sheets after a JSON round trip', async () => {
  const stored = await shrinkVisualForStorage(await sampleVisual(await render()));
  // Exactly what a run does: through JSON on the way in, and back out again.
  const readBack = JSON.parse(JSON.stringify(stored));

  const wb = await buildWorkbook(
    { summary: {}, pages: [], functionality: [], externalLinks: [] },
    readBack,
    null
  );
  const names = wb.worksheets.map((w) => w.name);
  assert.ok(names.includes('Visual Comparison'), names.join(', '));
  assert.ok(names.includes('Sections'), names.join(', '));
  // And it actually serialises — an unembeddable image throws here, not earlier.
  assert.ok((await wb.xlsx.writeBuffer()).byteLength > 0);
});

test('a failed comparison is passed through untouched', async () => {
  // The runner stores { error } when Figma is unreachable, and the report turns
  // that into "Visual diff not run: …". Shrinking must not get in the way of a
  // value that has no images in it.
  const failed = { error: 'no Figma token is configured', figmaUrl: 'x', pageUrl: 'y' };
  assert.deepEqual(await shrinkVisualForStorage(failed), failed);
  assert.equal(await shrinkVisualForStorage(null), null);
});
