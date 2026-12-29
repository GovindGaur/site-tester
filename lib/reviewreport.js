// The feedback on a review, as a workbook you can send to a client.
//
// ---------------- Why a spreadsheet and not a link ----------------
//
// The review link is the better way to *work* through feedback — it is live,
// it threads, and the page is right there underneath. What it is not is an
// artefact. It cannot be attached to an invoice, filed against a project, or
// read by somebody who was never sent the link, and it stops being true the
// moment the review is deleted. Sign-off needs a thing that stays still.
//
// Styled from lib/report.js rather than from scratch: a client who gets a site
// audit and a feedback export in the same week should see one brand and one
// set of conventions, not two tools.
//
// ---------------- What is in a row ----------------
//
// Everything needed to act on one comment without opening anything else: which
// page (as a link to the real site, not the proxy host), what was said, who
// said it, what has happened to it since, and a picture of the thing being
// talked about. The picture is the part that makes the rest usable — "the
// spacing is wrong here" is not actionable prose on its own.

import ExcelJS from 'exceljs';
import sharp from 'sharp';
import { COMMENT_STATUSES, normaliseCommentStatus, describeEnv } from './reviews.js';
import { styleHeader } from './report.js';

/* ---------------- Styling, shared with the audit workbook ---------------- */

// One pale tint per status, readable under black text on a white sheet — the
// same reasoning as the pass/fail fills in lib/report.js. Keyed off the status
// list so a fifth status added there shows up here as plain white rather than
// as a wrong colour.
const STATUS_FILL = {
  active: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFDCE7FB' } },
  in_progress: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF6E9D2' } },
  in_review: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE9E0F8' } },
  resolved: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFDFF3E4' } },
};

const labelOf = (key) =>
  (COMMENT_STATUSES.find((s) => s.key === key) || { label: key }).label;

/* ---------------- The picture ----------------
 *
 * A window of the captured page centred on the pin, with the marker drawn back
 * on. Not the whole page: a capture is routinely six thousand pixels tall, and
 * shrunk into a cell it is a grey smudge that answers nothing.
 *
 * The crop is taken at the capture's own scale and only then resized, so what
 * lands in the sheet is real pixels rather than an enlargement.
 */

// Big enough to carry context around the pin — a heading and the thing under
// it — and small enough that the text in it is still legible once it has been
// resized into a cell.
const CROP_W = 720;
const CROP_H = 440;
const CELL_W = 480;

const clamp = (n, lo, hi) => Math.max(lo, Math.min(n, hi));

/**
 * @returns {Promise<{png: Buffer, width: number, height: number} | null>}
 *   null whenever there is nothing honest to show — no capture stored, no pin
 *   (a general note about the page has no position), or an image that will not
 *   decode. A missing picture is a blank cell, never a wrong one.
 */
export async function pinCrop(shot, comment, tint = '#2563eb', number = null) {
  if (!shot || comment.x_pct == null || comment.y_px == null) return null;
  try {
    const img = sharp(shot);
    const meta = await img.metadata();
    const iw = meta.width || 0;
    const ih = meta.height || 0;
    if (!iw || !ih) return null;

    // The window, clamped inside the image. A pin near an edge gives a crop
    // that is off-centre rather than one that fails.
    const w = Math.min(CROP_W, iw);
    const h = Math.min(CROP_H, ih);
    const px = clamp(Math.round(comment.x_pct * iw), 0, iw);
    const py = clamp(Math.round(comment.y_px), 0, ih);
    const left = clamp(px - Math.round(w / 2), 0, iw - w);
    const top = clamp(py - Math.round(h / 2), 0, ih - h);

    // Where the pin ends up inside the crop, which is not the middle once the
    // window has been pushed off an edge.
    const mx = px - left;
    const my = py - top;
    const marker = Buffer.from(
      `<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg">
         <circle cx="${mx}" cy="${my}" r="34" fill="none" stroke="${tint}" stroke-width="3" opacity="0.55"/>
         <circle cx="${mx}" cy="${my}" r="15" fill="${tint}" stroke="#ffffff" stroke-width="3"/>
         ${
           number == null
             ? ''
             : `<text x="${mx}" y="${my + 5}" text-anchor="middle" font-family="Arial,Helvetica,sans-serif"
                  font-size="15" font-weight="bold" fill="#ffffff">${number}</text>`
         }
       </svg>`
    );

    // Two passes, not one chain. sharp applies a resize to the *composited*
    // result inconsistently — see the same note in lib/sections.js, where
    // chaining silently produced the wrong geometry.
    const cropped = await img.extract({ left, top, width: w, height: h }).png().toBuffer();
    const marked = await sharp(cropped).composite([{ input: marker, top: 0, left: 0 }]).png().toBuffer();

    const scale = Math.min(1, CELL_W / w);
    const outW = Math.round(w * scale);
    const outH = Math.round(h * scale);
    const png = scale < 1 ? await sharp(marked).resize({ width: outW }).png().toBuffer() : marked;
    return { png, width: outW, height: outH };
  } catch {
    // A capture that will not decode is a blank cell. Failing the whole export
    // because one of twenty pictures is broken would be the wrong trade.
    return null;
  }
}

/** An attached image, shrunk to fit a cell. Same forgiving contract as above. */
export async function fitImage(bytes, box = 260) {
  if (!bytes || !bytes.length) return null;
  try {
    const meta = await sharp(bytes).metadata();
    const iw = meta.width || 0;
    const ih = meta.height || 0;
    if (!iw || !ih) return null;
    const scale = Math.min(1, box / Math.max(iw, ih));
    const outW = Math.round(iw * scale);
    const outH = Math.round(ih * scale);
    const png = await sharp(bytes).resize({ width: outW }).png().toBuffer();
    return { png, width: outW, height: outH };
  } catch {
    return null;
  }
}

/* ---------------- The workbook ---------------- */

const stamp = (iso) => {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? new Date(ms) : null;
};

// The thread under a comment, as one cell. Flattened rather than given rows of
// its own: a reply is context for the point above it, and splitting it out
// turns a list of twenty things to fix into a list of forty rows, half of
// which are "ok will do".
const repliesText = (replies) =>
  replies
    .map((r) => `${r.author_name}: ${String(r.body || '').trim()}`)
    .join('\n\n');

/**
 * @param review        the reviews row
 * @param comments      every review_comments row, replies included
 * @param opts.shotFor  (device, path) => Buffer|null — the stored capture
 * @param opts.filesFor (commentId) => [{ name, bytes }]
 * @param opts.pageUrl  (path) => string — the page on the real site
 * @param opts.shareUrl the review link, for the summary sheet
 */
export async function buildFeedbackWorkbook(review, comments, opts = {}) {
  const { shotFor = () => null, filesFor = () => [], pageUrl = (p) => p, shareUrl = '' } = opts;

  const wb = new ExcelJS.Workbook();
  wb.creator = 'Site Tester';
  wb.created = new Date();

  const all = comments || [];
  const top = all.filter((c) => !c.parent_id);
  const repliesTo = (id) => all.filter((c) => c.parent_id === id);

  /* ---- Feedback ---- */
  const fs = wb.addWorksheet('Feedback');
  fs.columns = [
    { header: '#', key: 'n', width: 5 },
    { header: 'Page', key: 'page', width: 30 },
    { header: 'Status', key: 'status', width: 13 },
    { header: 'Label', key: 'label', width: 14 },
    { header: 'Left by', key: 'author', width: 18 },
    { header: 'Date', key: 'date', width: 12 },
    { header: 'Comment', key: 'body', width: 52 },
    { header: 'Replies', key: 'replies', width: 40 },
    { header: 'Assigned to', key: 'assignee', width: 15 },
    { header: 'Left on', key: 'env', width: 26 },
    { header: 'Screenshot', key: 'shot', width: 68 },
    { header: 'Attachment 1', key: 'a1', width: 36 },
    { header: 'Attachment 2', key: 'a2', width: 36 },
    { header: 'Attachment 3', key: 'a3', width: 36 },
  ];
  styleHeader(fs.getRow(1));

  const shotCol = fs.columns.findIndex((c) => c.key === 'shot');

  for (const [i, c] of top.entries()) {
    const status = normaliseCommentStatus(c.status);
    const env = describeEnv({
      userAgent: c.user_agent,
      screenW: c.screen_w,
      screenH: c.screen_h,
    });
    const path = c.path || '/';
    const replies = repliesTo(c.id);

    const row = fs.addRow({
      // The pin number, so a row can be matched to the marker on the page.
      n: i + 1,
      page: path,
      status: labelOf(status),
      label: c.label || '',
      author: c.author_name,
      date: stamp(c.created_at),
      body: String(c.body || '').trim(),
      replies: repliesText(replies),
      assignee: c.assignee || '',
      env: [c.device, env && env.browser, env && env.os, env && env.screen]
        .filter(Boolean)
        .join(' · '),
    });

    // A link to the page on the real site. The proxy host is ours and means
    // nothing to a client, and nothing outside a live review.
    row.getCell('page').value = { text: path, hyperlink: pageUrl(path) };
    row.getCell('page').font = { color: { argb: 'FF0563C1' }, underline: true };
    row.getCell('status').fill = STATUS_FILL[status] || undefined;
    row.getCell('date').numFmt = 'yyyy-mm-dd';
    for (const key of ['page', 'body', 'replies', 'env', 'label']) {
      row.getCell(key).alignment = { wrapText: true, vertical: 'top' };
    }

    let tallest = 0;

    const crop = await pinCrop(
      shotFor(c.device, path),
      c,
      (COMMENT_STATUSES.find((s) => s.key === status) || {}).colour,
      i + 1
    );
    if (crop) {
      const id = wb.addImage({ base64: crop.png.toString('base64'), extension: 'png' });
      fs.addImage(id, {
        tl: { col: shotCol, row: row.number - 1 },
        ext: { width: crop.width, height: crop.height },
        editAs: 'oneCell',
      });
      tallest = Math.max(tallest, crop.height);
    }

    // The reviewer's own screenshots, in the columns after it. Up to three,
    // which is the ceiling the upload box enforces (attachments.MAX_FILES), so
    // three columns can never be one too few.
    const files = filesFor(c.id) || [];
    for (const [n, file] of files.slice(0, 3).entries()) {
      const fit = await fitImage(file.bytes);
      if (!fit) continue;
      const id = wb.addImage({ base64: fit.png.toString('base64'), extension: 'png' });
      fs.addImage(id, {
        tl: { col: shotCol + 1 + n, row: row.number - 1 },
        ext: { width: fit.width, height: fit.height },
        editAs: 'oneCell',
      });
      tallest = Math.max(tallest, fit.height);
    }

    // Excel row heights are in points, not pixels — three quarters of a pixel
    // each. Capped, because one very tall attachment should not leave a screen
    // of white between two comments.
    if (tallest) row.height = Math.min(tallest, 420) * 0.75 + 6;
  }

  fs.views = [{ state: 'frozen', ySplit: 1 }];
  if (top.length) fs.autoFilter = { from: 'A1', to: { row: 1, column: 10 } };

  /* ---- Summary ---- */
  const sum = wb.addWorksheet('Summary');
  sum.columns = [
    { header: 'Metric', key: 'metric', width: 30 },
    { header: 'Value', key: 'value', width: 72 },
  ];
  styleHeader(sum.getRow(1));

  const add = (metric, value) => {
    const row = sum.addRow({ metric, value });
    row.getCell('metric').font = { bold: true };
    row.getCell('value').alignment = { wrapText: true, vertical: 'top' };
    return row;
  };

  add('Review', review.title || '');
  add('Site', review.url || '');
  if (shareUrl) add('Review link', shareUrl);
  add('Exported', new Date()).getCell('value').numFmt = 'yyyy-mm-dd hh:mm';
  if (review.deadline) add('Feedback due', stamp(review.deadline)).getCell('value').numFmt = 'yyyy-mm-dd';
  add('Comments', top.length);
  add('Replies', all.length - top.length);

  sum.addRow({});
  styleHeader(sum.addRow({ metric: 'By status', value: 'Comments' }));
  for (const s of COMMENT_STATUSES) {
    const n = top.filter((c) => normaliseCommentStatus(c.status) === s.key).length;
    const row = sum.addRow({ metric: s.label, value: n });
    row.getCell('metric').fill = STATUS_FILL[s.key] || undefined;
  }

  sum.addRow({});
  styleHeader(sum.addRow({ metric: 'By page', value: 'Comments' }));
  for (const [path, n] of countBy(top, (c) => c.path || '/')) sum.addRow({ metric: path, value: n });

  // Only when somebody is actually carrying work — a column of "(nobody)" on a
  // review nobody has triaged says less than leaving it out.
  const assigned = top.filter((c) => c.assignee);
  if (assigned.length) {
    sum.addRow({});
    styleHeader(sum.addRow({ metric: 'By owner', value: 'Comments' }));
    for (const [who, n] of countBy(assigned, (c) => c.assignee)) sum.addRow({ metric: who, value: n });
  }

  return wb;
}

// Counted in first-seen order rather than sorted: the pages come out in the
// order they were commented on, which is roughly the order somebody walked the
// site, and that reads better than alphabetical.
function countBy(rows, key) {
  const out = new Map();
  for (const row of rows) {
    const k = key(row);
    out.set(k, (out.get(k) || 0) + 1);
  }
  return [...out.entries()];
}

/** `feedback-nextdivan.co.uk-2026-09-23.xlsx` */
export function feedbackFilename(review) {
  let host = 'review';
  try {
    host = new URL(review.url).hostname.replace(/^www\./, '');
  } catch {
    /* keep default */
  }
  const day = new Date().toISOString().slice(0, 10);
  return `feedback-${host}-${day}.xlsx`.replace(/[^a-z0-9._-]/gi, '-');
}
