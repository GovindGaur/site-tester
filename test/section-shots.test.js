// What the Sections sheet shows next to each row.
//
// A skipped row says "not compared" and nothing else. Without a crop beside it,
// the reader has no way to tell which part of the page was skipped — and the
// column reads as "nothing here" rather than "nothing was claimed here". So
// every section now carries an image, and the colour of the box is what
// separates a finding from a section nobody looked at. Drawing red on a skipped
// section would be the false alarm the skip exists to avoid.
import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { annotateSections } from '../lib/sections.js';

const PAGE_W = 600;
const PAGE_H = 3000;

const blankPage = () =>
  sharp({
    create: { width: PAGE_W, height: PAGE_H, channels: 3, background: { r: 255, g: 255, b: 255 } },
  })
    .png()
    .toBuffer();

// The three shapes that matter: a skipped section, a flagged one, and a section
// tall enough to need cutting.
const PAGE_SECS = [
  { index: 0, label: 'header', top: 0, left: 0, width: PAGE_W, height: 200, gapAbove: 0, headingRect: null },
  {
    index: 1,
    label: 'div — Heylo',
    top: 300,
    left: 0,
    width: PAGE_W,
    height: 400,
    gapAbove: 100,
    headingRect: { left: 20, top: 320, width: 200, height: 40 },
  },
  { index: 2, label: 'section', top: 800, left: 0, width: PAGE_W, height: 2000, gapAbove: 100, headingRect: null },
];

const rowsFor = () => [
  { index: 0, flags: [] },
  { index: 1, flags: ['height'] },
  { index: 2, flags: [] },
];

// Counts pixels that read as the colour of a finding. Resizing interpolates, so
// this asks "is anything unmistakably red" rather than matching an exact value.
async function redPixels(png) {
  const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
  let n = 0;
  for (let i = 0; i < data.length; i += info.channels) {
    if (data[i] > 180 && data[i + 1] < 90 && data[i + 2] < 90) n++;
  }
  return n;
}

test('every section gets a crop, not just the ones with a finding', async () => {
  const rows = rowsFor();
  await annotateSections({ pagePng: await blankPage(), pageSecs: PAGE_SECS, rows });
  for (const r of rows) {
    assert.ok(Buffer.isBuffer(r.annotatedPng), `section ${r.index} has no image (${r.annotateError || 'no error'})`);
  }
});

test('a finding is drawn wider than a section nobody is claiming anything about', async () => {
  const rows = rowsFor();
  await annotateSections({ pagePng: await blankPage(), pageSecs: PAGE_SECS, rows });
  assert.equal(rows[1].annotatedW, 480, 'the flagged crop is the one worth reading closely');
  assert.equal(rows[0].annotatedW, 320);
  assert.equal(rows[2].annotatedW, 320);
});

test('red means a finding, so a skipped section is outlined in grey', async () => {
  const rows = rowsFor();
  await annotateSections({ pagePng: await blankPage(), pageSecs: PAGE_SECS, rows });
  assert.ok((await redPixels(rows[1].annotatedPng)) > 0, 'the flagged section must be boxed in red');
  assert.equal(await redPixels(rows[0].annotatedPng), 0, 'a skipped section must not look like a failure');
  assert.equal(await redPixels(rows[2].annotatedPng), 0);
});

test('a very tall section is cut rather than turned into a skyscraper', async () => {
  const rows = rowsFor();
  await annotateSections({ pagePng: await blankPage(), pageSecs: PAGE_SECS, rows });
  // 2000px of section would be ~1080px tall at 320 wide. The cap is 1400 page
  // pixels, so it lands near 747 — the point is that it is bounded, not exact.
  assert.ok(rows[2].annotatedH < 800, `tall section came out ${rows[2].annotatedH}px tall`);
  // …and the short one is not padded up to the cap.
  assert.ok(rows[0].annotatedH < 200, `short section came out ${rows[0].annotatedH}px tall`);
});

test('one unusable section does not cost the others their image', async () => {
  // A row whose section is missing (a page that changed under the comparison)
  // used to throw into the per-row catch. It still must not stop the loop.
  const rows = [...rowsFor(), { index: 99, flags: [] }];
  await annotateSections({ pagePng: await blankPage(), pageSecs: PAGE_SECS, rows });
  assert.equal(rows[3].annotatedPng, undefined);
  assert.ok(Buffer.isBuffer(rows[0].annotatedPng));
  assert.ok(Buffer.isBuffer(rows[2].annotatedPng));
});
