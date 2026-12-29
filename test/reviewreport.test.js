// The feedback export. This is the one thing in the review feature that leaves
// the app as a file, so the tests are weighted towards what a client would see
// in it: that the picture is of the right place, that a missing picture is a
// blank cell rather than a failed export, and that nothing the review page
// deliberately withholds turns up in a spreadsheet instead.
import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import {
  buildFeedbackWorkbook,
  feedbackFilename,
  pinCrop,
  fitImage,
} from '../lib/reviewreport.js';

const REVIEW = {
  id: 1,
  title: 'nextdivan.co.uk',
  url: 'https://www.nextdivan.co.uk/',
  deadline: null,
};

const COMMENT = (over = {}) => ({
  id: 1,
  parent_id: null,
  author_name: 'Priya Shah',
  author_email: 'priya@client.test',
  body: 'The heading is the wrong one',
  x_pct: 0.5,
  y_px: 400,
  device: 'desktop',
  path: '/sofas',
  status: 'active',
  label: null,
  assignee: null,
  user_agent:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36',
  screen_w: 1613,
  screen_h: 885,
  created_at: '2026-09-20T10:00:00.000Z',
  ...over,
});

// A stand-in capture: a tall image, like the real thing, with a distinctly
// coloured band where the pin is so the crop can be checked against it.
async function fakeCapture({ width = 1440, height = 6000, bandAt = 400 } = {}) {
  const band = await sharp({
    create: { width, height: 80, channels: 3, background: { r: 255, g: 0, b: 0 } },
  })
    .png()
    .toBuffer();
  return sharp({
    create: { width, height, channels: 3, background: { r: 255, g: 255, b: 255 } },
  })
    .composite([{ input: band, top: bandAt - 40, left: 0 }])
    .png()
    .toBuffer();
}

/* ---------------- The picture ---------------- */

test('the crop is a window on the pin, not the whole page', async () => {
  // The point of cropping: a 1440x6000 capture shrunk into a cell is a grey
  // smudge that answers nothing.
  const crop = await pinCrop(await fakeCapture(), COMMENT(), '#2563eb', 1);
  assert.ok(crop, 'a pinned comment with a capture should produce one');
  assert.ok(crop.width <= 480, 'fits a cell');
  assert.ok(crop.height < 1000, `should be a window, got ${crop.height}px tall`);

  const meta = await sharp(crop.png).metadata();
  assert.equal(meta.width, crop.width, 'reported width matches the image');
  assert.equal(meta.height, crop.height);
});

test('the crop shows the place the comment was left, wherever it is on the page', async () => {
  // Checked by content rather than by arithmetic: the red band sits at the
  // pin, so a crop that found the right place contains it and a crop of the
  // wrong part of the page is blank white.
  //
  // Measured over every row, not the middle one. A pin within half a window of
  // an edge cannot be centred — the window clamps inside the image — so it
  // comes out off-centre while still showing the right thing, and asserting on
  // the middle row would fail the very case the clamp exists for.
  const bandFound = async (yPx) => {
    const crop = await pinCrop(await fakeCapture({ bandAt: yPx }), COMMENT({ y_px: yPx }));
    const { data, info } = await sharp(crop.png).raw().toBuffer({ resolveWithObject: true });
    let best = 0;
    for (let y = 0; y < info.height; y++) {
      let red = 0;
      for (let x = 0; x < info.width; x++) {
        const at = (y * info.width + x) * info.channels;
        if (data[at] > 200 && data[at + 1] < 80) red++;
      }
      best = Math.max(best, red / info.width);
    }
    return best;
  };

  assert.ok((await bandFound(3000)) > 0.5, 'a pin in the middle of a long page');
  assert.ok((await bandFound(60)) > 0.5, 'a pin near the top, where the window clamps');
  assert.ok((await bandFound(5950)) > 0.5, 'and near the bottom');

  // The far half of a 6000px page must not leak into a crop taken at the top —
  // otherwise "it contains the band" would pass for a crop of anywhere.
  const wrongPlace = await pinCrop(await fakeCapture({ bandAt: 5000 }), COMMENT({ y_px: 400 }));
  const { data, info } = await sharp(wrongPlace.png).raw().toBuffer({ resolveWithObject: true });
  let red = 0;
  for (let i = 0; i < data.length; i += info.channels) {
    if (data[i] > 200 && data[i + 1] < 80) red++;
  }
  // Not zero: the marker drawn on the crop is itself coloured.
  assert.ok(red / (info.width * info.height) < 0.05, 'a distant band is not in this window');
});

test('a comment with nothing to show gets a blank cell, not an error', async () => {
  const shot = await fakeCapture();
  // A general note about the page carries no pin, so there is no place to crop.
  assert.equal(await pinCrop(shot, COMMENT({ x_pct: null, y_px: null })), null);
  // No capture stored for that page and width.
  assert.equal(await pinCrop(null, COMMENT()), null);
  // Bytes that are not an image at all — a row edited by hand, a truncated
  // write. One unreadable picture must not fail the whole export.
  assert.equal(await pinCrop(Buffer.from('not an image'), COMMENT()), null);
});

test('an attached image is shrunk to fit, never enlarged', async () => {
  const big = await sharp({
    create: { width: 1200, height: 800, channels: 3, background: { r: 0, g: 0, b: 255 } },
  }).png().toBuffer();
  const fit = await fitImage(big, 260);
  assert.equal(fit.width, 260);
  assert.equal(fit.height, Math.round((800 * 260) / 1200));

  const small = await sharp({
    create: { width: 40, height: 30, channels: 3, background: { r: 0, g: 0, b: 255 } },
  }).png().toBuffer();
  assert.equal((await fitImage(small, 260)).width, 40, 'a small picture is left alone');

  assert.equal(await fitImage(null), null);
  assert.equal(await fitImage(Buffer.from('nope')), null);
});

/* ---------------- The workbook ---------------- */

const build = (comments, opts) => buildFeedbackWorkbook(REVIEW, comments, opts);
const cellsOf = (sheet, row) => sheet.getRow(row).values;

test('one row per comment, with the page as a link to the real site', async () => {
  const wb = await build([COMMENT()], { pageUrl: (p) => 'https://www.nextdivan.co.uk' + p });
  const fs = wb.getWorksheet('Feedback');
  assert.equal(fs.rowCount, 2, 'a header and one comment');

  const row = fs.getRow(2);
  assert.equal(row.getCell('n').value, 1, 'the pin number, so a row matches the marker');
  assert.equal(row.getCell('author').value, 'Priya Shah');
  assert.equal(row.getCell('body').value, 'The heading is the wrong one');
  assert.equal(row.getCell('status').value, 'Active');
  // The proxy host is ours and means nothing outside a live review.
  assert.deepEqual(row.getCell('page').value, {
    text: '/sofas',
    hyperlink: 'https://www.nextdivan.co.uk/sofas',
  });
  assert.match(String(row.getCell('env').value), /Chrome 152/);
  assert.match(String(row.getCell('env').value), /1613x885/);
});

test('a reply is context on its comment, not a row of its own', async () => {
  // Otherwise twenty things to fix become forty rows, half of them "ok will do".
  const wb = await build([
    COMMENT(),
    COMMENT({ id: 2, parent_id: 1, author_name: 'Govind', body: 'Fixed in v0.4' }),
  ]);
  const fs = wb.getWorksheet('Feedback');
  assert.equal(fs.rowCount, 2, 'still one comment row');
  assert.match(String(fs.getRow(2).getCell('replies').value), /Govind: Fixed in v0\.4/);
});

test('no reviewer address reaches the file, in any cell', async () => {
  // The review page never publishes these — see publicComment — and this file
  // is the one thing that gets forwarded on.
  const wb = await build([COMMENT(), COMMENT({ id: 2, parent_id: 1, author_email: 'x@secret.test' })]);
  const fs = wb.getWorksheet('Feedback');
  const text = JSON.stringify([...Array(fs.rowCount + 1).keys()].map((i) => cellsOf(fs, i + 1)));
  assert.equal(text.includes('priya@client.test'), false);
  assert.equal(text.includes('x@secret.test'), false);
  assert.equal(text.includes('@'), false, 'nothing that looks like an address at all');
});

test('the summary counts what is outstanding and where', async () => {
  const wb = await build([
    COMMENT({ id: 1, status: 'active', path: '/sofas' }),
    COMMENT({ id: 2, status: 'resolved', path: '/sofas' }),
    COMMENT({ id: 3, status: 'in_progress', path: '/beds', assignee: 'Harsh' }),
  ]);
  const sum = wb.getWorksheet('Summary');
  const rows = [];
  sum.eachRow((r) => rows.push([r.getCell('metric').value, r.getCell('value').value]));
  const find = (k) => (rows.find((r) => r[0] === k) || [])[1];

  assert.equal(find('Comments'), 3);
  assert.equal(find('Active'), 1);
  assert.equal(find('In Progress'), 1);
  assert.equal(find('Resolved'), 1);
  assert.equal(find('In Review'), 0, 'a status with none still shows, as a zero');
  assert.equal(find('/sofas'), 2);
  assert.equal(find('/beds'), 1);
  assert.equal(find('Harsh'), 1);
});

test('a review nobody has triaged has no owner breakdown', async () => {
  // A column of blanks says less than leaving it out.
  const wb = await build([COMMENT()]);
  const rows = [];
  wb.getWorksheet('Summary').eachRow((r) => rows.push(r.getCell('metric').value));
  assert.equal(rows.includes('By owner'), false);
  assert.equal(rows.includes('By status'), true);
});

test('the workbook still builds when every picture is missing', async () => {
  // The export is the deliverable; a review whose captures have been swept
  // should still produce one, without the screenshots.
  const wb = await build([COMMENT(), COMMENT({ id: 2, x_pct: 0.2, y_px: 90 })], {
    shotFor: () => null,
  });
  assert.equal(wb.getWorksheet('Feedback').rowCount, 3);
});

test('the filename names the site and the day', async () => {
  assert.match(feedbackFilename(REVIEW), /^feedback-nextdivan\.co\.uk-\d{4}-\d{2}-\d{2}\.xlsx$/);
  // A review whose URL will not parse still gets a usable name rather than
  // throwing on the way out.
  assert.match(feedbackFilename({ url: 'not a url' }), /^feedback-review-\d{4}-\d{2}-\d{2}\.xlsx$/);
  assert.equal(/[^a-z0-9._-]/i.test(feedbackFilename({ url: 'https://a b.test/' })), false);
});

test('it writes a real file, pictures and all', async () => {
  // Everything above inspects the model. This checks the thing that actually
  // leaves the server: that ExcelJS can serialise it with images embedded.
  const shot = await fakeCapture();
  const attachment = await sharp({
    create: { width: 300, height: 200, channels: 3, background: { r: 0, g: 200, b: 0 } },
  }).png().toBuffer();

  const wb = await build([COMMENT()], {
    shotFor: () => shot,
    filesFor: () => [{ name: 'shot.png', bytes: attachment }],
    pageUrl: (p) => 'https://www.nextdivan.co.uk' + p,
    shareUrl: 'http://localhost:3000/review?t=rvw_x',
  });
  const buf = await wb.xlsx.writeBuffer();
  assert.ok(buf.byteLength > 5000, `expected a real workbook, got ${buf.byteLength} bytes`);
  // An .xlsx is a zip; "PK" is its signature.
  assert.equal(Buffer.from(buf).subarray(0, 2).toString(), 'PK');
});
