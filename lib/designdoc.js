// The design comparison as a Word document.
//
// A Design Match run compares one page against its Figma design. Its findings go
// in the Excel as measurements — three sheets of columns, which is the right
// shape for someone auditing and the wrong one for someone being told what to
// fix. This is the other shape: a numbered list, one plain sentence per finding,
// the annotated screenshot under it, as a .docx that gets uploaded to Drive.
//
// What it can honestly say is bounded by what the comparison can see. The
// vocabulary is seven flags — height, gap, font, font-size, weight, colour and
// the size of the box around a text — so this document reports type, spacing
// and box drift with evidence. It does not report that a border is missing or that a banner is
// cut off on mobile: nothing measures either, and a document that implies
// otherwise invites the question of why the obvious bug is absent.
import {
  Document,
  Packer,
  Paragraph,
  TextRun,
  ImageRun,
  HeadingLevel,
  AlignmentType,
  LevelFormat,
  ExternalHyperlink,
} from 'docx';
import sharp from 'sharp';
import { dims, flaggedBoxes, withoutPositionFindings } from './sections.js';

// Word renders these at about 96dpi, so a pixel here is a pixel on the page.
// 600 is a little under the 6.5in text column of a default A4 page with 1in
// margins — wide enough for a full-width crop to read, narrow enough to leave
// the numbered indent intact.
const MAX_IMAGE_W = 600;
const MAX_IMAGE_H = 620;
const NUMBERING_REF = 'findings';

/**
 * A stored image, sized for the page and re-encoded.
 *
 * JPEG rather than the PNG it arrives as. These are lossless screenshots of
 * photographic page content and the file is going through Drive's "Open with
 * Google Docs" conversion, which degrades on large uploads; on this material the
 * saving is large and the red annotation box survives it. `sharp` is already a
 * dependency and lib/reviewreport.js fitImage does the same job for reviews.
 *
 * Never upscales: the crop was cut at 480px and resampling adds no detail.
 */
async function sizedImage(base64) {
  if (!base64) return null;
  try {
    const bytes = Buffer.from(String(base64), 'base64');
    const meta = await sharp(bytes).metadata();
    const w = meta.width || 0;
    const h = meta.height || 0;
    if (!w || !h) return null;
    const scale = Math.min(1, MAX_IMAGE_W / w, MAX_IMAGE_H / h);
    const width = Math.max(1, Math.round(w * scale));
    const height = Math.max(1, Math.round(h * scale));
    const data = await sharp(bytes).resize({ width, withoutEnlargement: true }).jpeg({ quality: 78 }).toBuffer();
    return { data, width, height };
  } catch {
    // A finding is worth keeping without its picture.
    return null;
  }
}

/**
 * The section's name, as a person would say it.
 *
 * `pageLabel` is `tag + ' — ' + heading.slice(0, 40)`, so it needs unpicking:
 * split on the FIRST separator only, because a marketing heading contains em
 * dashes of its own, and trim a mid-word cut back to a space rather than
 * shipping `the "Everything you need to run your busin" section`.
 */
export function sectionName(row, index) {
  const label = String((row && row.pageLabel) || '');
  const cut = label.indexOf(' — ');
  let heading = cut >= 0 ? label.slice(cut + 3).trim() : '';

  if (heading.length >= 40) {
    const lastSpace = heading.lastIndexOf(' ');
    if (lastSpace > 20) heading = heading.slice(0, lastSpace);
    heading += '…';
  }
  if (heading) return `the “${heading}” section`;

  // No usable heading — a hero that is only an image, a banner strip. Commoner
  // than it sounds: nav, aria-hidden and icon-font text are all excluded from
  // the headings a section can be named by.
  const figma = String((row && row.figmaName) || '');
  if (figma && figma !== '—' && figma !== '(matched by text)') return `the “${figma}” section`;
  return `the ${ordinal(index + 1)} section down the page`;
}

function ordinal(n) {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

/** A font family as a reader should see it: the first name, not the CSS stack. */
const familyName = (f) =>
  String(f || '')
    .split(',')[0]
    .replace(/["']/g, '')
    .trim();

/**
 * One finding, in a sentence.
 *
 * Numbers are kept. The standing rule is never to show a number that cannot be
 * acted on — the pixel-mismatch percentage is that, and it is not here — but a
 * height or offset delta is the actionable half: "taller than the design" with
 * no magnitude is the one form a developer cannot do anything with.
 *
 * Returns the sentences in order; empty when no flag had anything worth saying.
 */
export function findingSentences(row, index) {
  return findings(row, index).map((f) => f.text);
}

// Each finding with the flag it reports and the design text it is about, which is what keys it as an issue.
function findings(row, index) {
  const where = sectionName(row, index);
  const flags = new Set(row.flags || []);
  const texts = row.texts || [];
  const out = [];

  // Section geometry. Withheld entirely on a frame that is not a stack — see
  // stackedReason — so when these are present they were genuinely measured.
  if (flags.has('height') && typeof row.heightFigma === 'number') {
    const diff = row.heightPage - row.heightFigma;
    out.push({
      flag: 'height',
      subject: '',
      text:
        `${cap(where)} is ${Math.abs(diff)}px ${diff > 0 ? 'taller' : 'shorter'} than the design ` +
        `(${row.heightPage}px against ${row.heightFigma}px).`,
    });
  }
  if (flags.has('gap') && typeof row.gapFigma === 'number') {
    const diff = row.gapPage - row.gapFigma;
    out.push({
      flag: 'gap',
      subject: '',
      text:
        `The space above ${where} is ${Math.abs(diff)}px ${diff > 0 ? 'more' : 'less'} than the design ` +
        `(${row.gapPage}px against ${row.gapFigma}px).`,
    });
  }

  // Type. Grouped, because a font substitution is one @font-face affecting every
  // text in the section and a sentence per text would be a page of the same line.
  const groupOf = (flag) => texts.filter((t) => (t.flags || []).includes(flag));

  const fonts = groupOf('font');
  if (fonts.length) {
    const t = fonts[0];
    out.push({
      flag: 'font',
      subject: t.figmaText,
      text:
        `${cap(where)} uses ${familyName(t.fontPage)} where the design specifies ` +
        `${familyName(t.fontFigma)}${countSuffix(fonts.length, texts.length)}.`,
    });
  }

  const sizes = groupOf('font-size');
  if (sizes.length) {
    const t = sizes[0];
    out.push({
      flag: 'font-size',
      subject: t.figmaText,
      text:
        `The font size of text in ${where} is ${t.sizePage}px where the design has ${t.sizeFigma}px` +
        `${countSuffix(sizes.length, texts.length)}.`,
    });
  }

  const weights = groupOf('weight');
  if (weights.length) {
    const t = weights[0];
    out.push({
      flag: 'weight',
      subject: t.figmaText,
      text:
        `The font weight of text in ${where} is ${t.weightPage} where the design has ${t.weightFigma}` +
        `${countSuffix(weights.length, texts.length)}.`,
    });
  }

  const colours = groupOf('colour');
  if (colours.length) {
    const t = colours[0];
    out.push({
      flag: 'colour',
      subject: t.figmaText,
      text:
        `The text colour in ${where} is ${t.colourPage} where the design has ${t.colourFigma}` +
        `${countSuffix(colours.length, texts.length)}.`,
    });
  }

  // Box size, worded from the box furthest out. Horizontal position used to be
  // reported here and no longer is — see compareOneText.
  const boxes = flaggedBoxes(texts);
  if (boxes.length) {
    const b = boxes[0];
    const more = boxes.length > 1 ? ` (${boxes.length} boxes differ)` : '';
    out.push({
      flag: 'box',
      subject: b.figmaText || b.text,
      text:
        `In ${where}, the box around “${String(b.text).slice(0, 48)}” is ${dims(b.boxPage)}px ` +
        `where the design has ${dims(b.boxFigma)}px${more}.`,
    });
  }

  return out;
}

// One run issue per Word-report sentence, keyed on the design side, which does not move between runs the way a carousel does.
export function designIssueList(stored) {
  const visual = withoutPositionFindings(stored);
  if (!visual || visual.error || !visual.sections) return [];
  const url = visual.pageUrl || '';
  const page = url.split('#')[0];
  const rows = visual.sections.rows || [];
  const out = missingFindings(visual).map((m) => ({
    key: ['design', page, 'missing', '', m.heading.toLowerCase()].join('|'),
    type: 'Design difference',
    url,
    detail: m.text,
    section: -1 - m.k,
    hasShot: !!visual.figmaPng,
  }));
  rows.forEach((row, i) => {
    if (!row.compared || !(row.flags || []).length) return;
    for (const f of findings(row, i)) {
      const subject = String(f.subject || '').trim().replace(/\s+/g, ' ').toLowerCase();
      out.push({ key: ['design', page, f.flag, row.figmaName || '', subject].join('|'), type: 'Design difference', url, detail: f.text, section: i, hasShot: !!row.annotatedPng });
    }
  });
  return out;
}

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/** "(4 of 6 text items)" — only where the section has more than one. */
const countSuffix = (hit, total) => (total > 1 ? ` (${hit} of ${total} text items)` : '');

/**
 * Build the document.
 *
 * `visual` is the stored comparison from a Design Match run. Every empty case
 * produces a document that says what happened rather than an empty file: a run
 * with no comparison, a comparison that failed, and a comparison that found
 * nothing are three different answers and a reader deserves to know which.
 */
export async function buildDesignDoc({ visual: stored, site, run }) {
  // A run stored before the position check was retired still carries it.
  const visual = withoutPositionFindings(stored);
  const kids = [];
  const p = (text, opts = {}) => new Paragraph({ text, ...opts });

  kids.push(p('Design comparison', { heading: HeadingLevel.TITLE }));
  kids.push(
    new Paragraph({
      children: [
        new TextRun({ text: (site && site.name) || 'Site', bold: true }),
        new TextRun({ text: `  ·  version ${(run && run.version) || '—'}` }),
      ],
    })
  );
  if (visual && visual.pageUrl) {
    kids.push(
      new Paragraph({
        children: [
          new TextRun({ text: 'Page: ' }),
          new ExternalHyperlink({ link: visual.pageUrl, children: [new TextRun({ text: visual.pageUrl, style: 'Hyperlink' })] }),
        ],
      })
    );
  }
  if (visual && visual.figmaUrl) {
    kids.push(
      new Paragraph({
        children: [
          new TextRun({ text: 'Design: ' }),
          new ExternalHyperlink({ link: visual.figmaUrl, children: [new TextRun({ text: visual.figmaUrl, style: 'Hyperlink' })] }),
        ],
      })
    );
  }
  kids.push(p(''));

  if (!visual) {
    kids.push(p('This run did not compare the page against a design.'));
    return pack(kids);
  }
  if (visual.error) {
    kids.push(p(`The comparison did not run: ${visual.error}`));
    return pack(kids);
  }

  // The whole-page pixel diff used to lead the document, on the argument that it
  // is the one thing showing a problem the flags cannot name. It was removed
  // after seeing it rendered: a full-page overlay where most of the page is red
  // tells a reader nothing they can act on, and it was the largest thing in the
  // file. The per-finding crops below carry the evidence, and each one has a red
  // box around the specific thing its sentence is about.
  //
  // `visual.diffPng` is still stored and still in the workbook — this is about
  // what belongs in a document somebody reads.

  const rows = (visual.sections && visual.sections.rows) || [];
  const flagged = rows.filter((r) => (r.flags || []).length);
  const compared = rows.filter((r) => r.compared !== false).length;

  kids.push(p('Findings', { heading: HeadingLevel.HEADING_2 }));

  // A comparison that matched nothing found nothing, which is not the same as finding no differences.
  if (rows.length && !compared) {
    kids.push(
      p(
        `Nothing was compared: none of the page's ${rows.length} sections could be matched to the design, so this is not a pass. ` +
          'Check that the Figma link points at this page’s whole frame, not at one layer inside it.'
      )
    );
    return pack(kids);
  }
  if (compared < rows.length) {
    kids.push(p(`${compared} of the page's ${rows.length} sections were compared; the rest could not be matched to the design.`, { italics: true }));
  }

  // Why two columns of the measurements are missing, where they are. Silence
  // here reads as "no difference found", which is the opposite of the truth.
  if (visual.sections && visual.sections.stackedReason) {
    kids.push(p(visual.sections.stackedReason, { italics: true }));
    kids.push(p(''));
  }

  const missing = missingFindings(visual);
  if (!flagged.length && !missing.length) {
    kids.push(p('No differences were found in the type, spacing or box sizes this comparison checks.'));
    return pack(kids);
  }

  let n = 0;
  for (const m of missing) {
    n++;
    kids.push(new Paragraph({ text: m.text, numbering: { reference: NUMBERING_REF, level: 0 }, spacing: { before: 200, after: 80 } }));
    const png = await missingSectionShot(visual, m.k);
    const shot = png ? await sizedImage(png.toString('base64')) : null;
    if (shot) {
      kids.push(p('As drawn in the design:', { indent: { left: 720 }, italics: true }));
      kids.push(
        new Paragraph({
          indent: { left: 720 },
          spacing: { after: 240 },
          children: [new ImageRun({ type: 'jpg', data: shot.data, transformation: { width: shot.width, height: shot.height } })],
        })
      );
    }
  }
  for (const row of flagged) {
    const sentences = findingSentences(row, rows.indexOf(row));
    if (!sentences.length) continue;

    for (const sentence of sentences) {
      n++;
      kids.push(
        new Paragraph({
          text: sentence,
          numbering: { reference: NUMBERING_REF, level: 0 },
          spacing: { before: 200, after: 80 },
        })
      );
    }

    // One picture per section, under its findings — the crop is the evidence for
    // all of them. A missing one means the crop failed, at annotation or at
    // storage; either way say so rather than leaving a silent gap.
    const shot = await sizedImage(row.annotatedPng);
    if (shot) {
      kids.push(
        new Paragraph({
          indent: { left: 720 },
          spacing: { after: 240 },
          children: [new ImageRun({ type: 'jpg', data: shot.data, transformation: { width: shot.width, height: shot.height } })],
        })
      );
    } else {
      kids.push(p('No screenshot available for this section.', { indent: { left: 720 }, italics: true, spacing: { after: 240 } }));
    }
  }

  if (!n) kids.push(p('No differences were found in the type, spacing or box sizes this comparison checks.'));
  return pack(kids);
}

function pack(children) {
  const doc = new Document({
    numbering: {
      config: [
        {
          reference: NUMBERING_REF,
          levels: [
            {
              level: 0,
              format: LevelFormat.DECIMAL,
              text: '%1.',
              alignment: AlignmentType.START,
              style: { paragraph: { indent: { left: 720, hanging: 360 } } },
            },
          ],
        },
      ],
    },
    sections: [{ children }],
  });
  return Packer.toBuffer(doc);
}

/** `design-comparison-<host>-<date>-v<version>.docx`, safe on every filesystem. */
export function designDocFilename(pageUrl, version, startedAt) {
  let host = 'page';
  try {
    host = new URL(pageUrl).hostname.replace(/^www\./, '');
  } catch {
    /* keep default */
  }
  const stamp = String(startedAt || '').slice(0, 10) || 'undated';
  // Sanitised as a whole, after everything is joined — reportFilename sanitises
  // before its caller appends the version, which lets a colon through.
  return `design-comparison-${host}-${stamp}-v${version || '0'}.docx`.replace(/[^a-z0-9._-]/gi, '-');
}

// What the dashboard shows of a stored comparison: the Word report's findings, without building the document.
export function designFindingsView(stored) {
  const visual = withoutPositionFindings(stored);
  const base = { pageUrl: (visual && visual.pageUrl) || null, figmaUrl: (visual && visual.figmaUrl) || null };
  if (!visual || visual.error || !visual.sections) {
    return { ...base, error: (visual && visual.error) || 'The comparison did not run.', sectionsTotal: 0, sectionsCompared: 0, note: null, findings: [] };
  }
  const rows = visual.sections.rows || [];
  const findings = missingFindings(visual).map((m) => ({ index: -1 - m.k, section: `the “${m.heading}” ${m.block ? 'block' : 'section'}`, sentences: [m.text], hasShot: !!visual.figmaPng }));
  rows.forEach((row, i) => {
    if (row.compared === false || !(row.flags || []).length) return;
    const sentences = findingSentences(row, i);
    if (sentences.length) findings.push({ index: i, section: sectionName(row, i), sentences, hasShot: !!row.annotatedPng });
  });
  return {
    ...base,
    error: null,
    sectionsTotal: rows.length,
    sectionsCompared: rows.filter((r) => r.compared !== false).length,
    note: visual.sections.stackedReason || null,
    findings,
  };
}

// Design sections the page has nothing for, worded for the report; `k` indexes sections.missing.
export function missingFindings(visual) {
  const rows = (visual && visual.sections && visual.sections.rows) || [];
  return ((visual && visual.sections && visual.sections.missing) || []).map((m, k) => {
    const heading = String(m.heading || m.name || '').trim().replace(/\s+/g, ' ').slice(0, 60);
    const near = (i) => (rows[i] ? sectionName(rows[i], i) : null);
    // A block inside a section the page does have, see missingDesignBlocks in lib/sections.js.
    if (m.kind === 'block') {
      const where = near(m.within) ? ` in ${near(m.within)}` : '';
      return { k, heading, block: true, text: `The design has a “${heading}” block${where} that is not on the page.` };
    }
    const between = near(m.after) && near(m.before) ? ` between ${near(m.after)} and ${near(m.before)}` : '';
    return { k, heading, text: `The design has a “${heading}” section${between} that is not on the page.` };
  });
}

// The missing section as the design draws it, cut from the stored Figma render.
export async function missingSectionShot(visual, k) {
  const m = visual && visual.sections && (visual.sections.missing || [])[k];
  if (!m || !visual.figmaPng || !visual.frameWidth) return null;
  try {
    const bytes = Buffer.from(String(visual.figmaPng), 'base64');
    const meta = await sharp(bytes).metadata();
    const scale = (meta.width || 0) / visual.frameWidth;
    const top = Math.max(0, Math.round(m.y * scale));
    const height = Math.min(Math.round(m.height * scale), (meta.height || 0) - top);
    // A missing block is cut to its own box; a missing section is the frame's full width.
    const left = m.left != null ? Math.max(0, Math.round(m.left * scale)) : 0;
    const width = m.width != null ? Math.min(Math.round(m.width * scale), (meta.width || 0) - left) : meta.width;
    if (!scale || height < 4 || width < 4) return null;
    return await sharp(bytes).extract({ left, top, width, height }).png().toBuffer();
  } catch {
    return null;
  }
}
