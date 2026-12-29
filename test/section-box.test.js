// The box a text sits in — a card, a button — against the one drawn in Figma.
//
// Asked for after a real run: the design gives the "Initial Consultation" card as
// "W Fixed 895px, H Fixed 157px", which is the number a designer checks and the
// comparison never read. It was reporting where each text started instead — "17px
// further left" about a card built at exactly the drawn size — and that check was
// retired in the same change. Both halves are pinned here.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compareSections,
  extractPageSections,
  flaggedBoxes,
  parseFigmaSections,
  withoutPositionFindings,
} from '../lib/sections.js';
import { buildWorkbook } from '../lib/report.js';
import { getBrowser } from '../lib/screenshot.js';

const STYLE = { fontFamily: 'Poppins', fontSize: '24px', fontWeight: '600', color: 'rgb(33, 41, 54)', lineHeight: 'normal' };

const pageText = (text, box, left = 520) => ({
  text,
  fontSize: 24,
  style: STYLE,
  rect: { left, top: 120, width: 300, height: 30 },
  box,
});
const figmaText = (chars, box, x = 520) => ({
  chars,
  fontFamily: 'Poppins',
  fontSize: 24,
  fontWeight: 600,
  color: { r: 0x21 / 255, g: 0x29 / 255, b: 0x36 / 255 },
  x,
  box,
});

const card = (width, height) => ({ left: 483, top: 100, width, height });

/** One section each side, holding the texts given. */
const compare = (pageTexts, figmaTexts) =>
  compareSections(
    [
      {
        label: 'div — Three Simple Steps',
        top: 0,
        left: 0,
        height: 400,
        width: 1651,
        gapAbove: 0,
        heading: pageTexts[0].style,
        headingText: pageTexts[0].text,
        headingRect: pageTexts[0].rect,
        texts: pageTexts,
      },
    ],
    [{ name: 'Steps', height: 400, gapAbove: 0, texts: figmaTexts }],
    { frameHeight: 1000 }
  ).rows[0];

/* ---------------- The comparison ---------------- */

test('a card 3px off its drawn height is not reported', () => {
  // The case from the screenshot: 895×160 built, 895×157 drawn.
  const row = compare(
    [pageText('Initial Consultation', card(895, 160))],
    [figmaText('Initial Consultation', card(895, 157))]
  );
  assert.deepEqual(row.flags, [], row.description);
  assert.equal(row.description, 'Matches the design.');
  // Still measured, for the Text elements sheet.
  assert.deepEqual(row.texts[0].boxPage, { width: 895, height: 160 });
  assert.deepEqual(row.texts[0].boxFigma, { width: 895, height: 157 });
});

test('10px is the limit: exactly 10 passes, 11 is reported', () => {
  const at = (h) =>
    compare([pageText('Initial Consultation', card(895, 157 + h))], [figmaText('Initial Consultation', card(895, 157))]);
  assert.deepEqual(at(10).flags, [], 'asked for: nothing up to 10px');
  assert.deepEqual(at(11).flags, ['box']);
  // Width is held to the same limit.
  const wide = compare([pageText('Initial Consultation', card(910, 157))], [figmaText('Initial Consultation', card(895, 157))]);
  assert.deepEqual(wide.flags, ['box']);
});

test('a card the wrong size is reported with both sizes', () => {
  const row = compare(
    [pageText('Initial Consultation', card(895, 180))],
    [figmaText('Initial Consultation', card(895, 157))]
  );
  assert.deepEqual(row.flags, ['box']);
  assert.equal(
    row.description,
    'Box size: the box around "Initial Consultation" is 895×180px on the page but 895×157px in Figma.'
  );
});

test('a box on one side only is skipped, not guessed at', () => {
  for (const [p, f] of [
    [card(895, 400), null],
    [null, card(895, 157)],
  ]) {
    const row = compare([pageText('Initial Consultation', p)], [figmaText('Initial Consultation', f)]);
    assert.deepEqual(row.flags, [], row.description);
    assert.equal(row.texts[0].boxPage, null, 'nothing to compare, so nothing is shown');
  }
});

test('two boxes half a width apart are different boxes, and skipped', () => {
  // A button on the page against the whole card in Figma. The difference between
  // them says nothing about either.
  const row = compare(
    [pageText('Call 24/7', { left: 332, top: 100, width: 127, height: 53 })],
    [figmaText('Call 24/7', card(1268, 274))]
  );
  assert.deepEqual(row.flags, [], row.description);
});

test('a card on the page against the text panel inside it in Figma is skipped', () => {
  // Measured on hf4you: the product card is one 428×529 element on the page; the
  // design draws an image and a 428×222 panel under it, in a group with no fill,
  // and the panel is the smallest painted layer around the price. Every card in
  // two sections read as "428×529px where the design has 428×222px".
  const row = compare(
    [pageText('from', { left: 60, top: 2049, width: 428, height: 529 })],
    [figmaText('from', { left: 60, top: 2564, width: 428, height: 222 })]
  );
  assert.deepEqual(row.flags, [], row.description);
  // Half the height is still the same box, wrongly sized, and still reported.
  const short = compare([pageText('from', card(895, 157))], [figmaText('from', card(895, 300))]);
  assert.deepEqual(short.flags, ['box'], short.description);
});

test('two texts in one card are one finding about that card', () => {
  const box = card(895, 200);
  const row = compare(
    [pageText('Initial Consultation', box), pageText('One of our specialist lawyers will assess your case', box)],
    [figmaText('Initial Consultation', card(895, 157)), figmaText('One of our specialist lawyers will assess your case', card(895, 157))]
  );
  assert.deepEqual(row.flags, ['box']);
  assert.equal(flaggedBoxes(row.texts).length, 1);
  assert.doesNotMatch(row.description, /boxes differ/, row.description);
});

test('two different cards off are counted', () => {
  const row = compare(
    [pageText('Initial Consultation', card(895, 200)), pageText('Strategic Defence Planning', { ...card(895, 180), top: 330 })],
    [figmaText('Initial Consultation', card(895, 157)), figmaText('Strategic Defence Planning', { ...card(895, 157), top: 330 })]
  );
  assert.match(row.description, /"Initial Consultation" is 895×200px/, 'named from the one furthest out');
  assert.match(row.description, /\(2 boxes differ\)/);
});

test('a text out of place across the page is no longer a finding', () => {
  // The run that retired it: 483px built, 500px drawn, card exactly the drawn size.
  const row = compare(
    [pageText('Initial Consultation', card(895, 157), 483)],
    [figmaText('Initial Consultation', card(895, 157), 500)]
  );
  assert.deepEqual(row.flags, [], row.description);
  assert.equal(row.texts[0].leftPage, 483, 'still measured');
  assert.equal(row.texts[0].leftFigma, 500);
});

/* ---------------- The Figma side ---------------- */

const node = (type, name, x, y, width, height, extra = {}) => ({
  type,
  name,
  absoluteBoundingBox: { x, y, width, height },
  ...extra,
});
const fill = { fills: [{ type: 'SOLID', color: { r: 1, g: 1, b: 1, a: 1 } }] };
const text = (chars, x, y) =>
  node('TEXT', chars, x, y, 250, 30, {
    characters: chars,
    style: { fontFamily: 'Poppins', fontSize: 24, fontWeight: 600 },
    fills: [{ type: 'SOLID', color: { r: 0, g: 0, b: 0, a: 1 } }],
  });

test('a Figma text is given the card drawn behind it, not the group around it', () => {
  // How the real file is drawn: the card is a sibling rectangle, and the group
  // holding both has no fill — and is 3px taller because a badge pokes out.
  const doc = node('FRAME', 'Page', 0, 0, 1651, 1000, {
    children: [
      node('GROUP', 'Steps', 0, 0, 1651, 400, {
        children: [
          node('RECTANGLE', 'Section background', 0, 0, 1651, 400, fill),
          node('GROUP', 'Group 8', 483, 97, 895, 160, {
            children: [
              node('RECTANGLE', 'Rectangle 6', 483, 100, 895, 157, fill),
              node('RECTANGLE', 'Hidden', 500, 110, 400, 60, { ...fill, visible: false }),
              node('FRAME', 'Unfilled wrapper', 510, 112, 320, 50, { fills: [] }),
              text('Initial Consultation', 520, 120),
            ],
          }),
        ],
      }),
    ],
  });
  const { sections } = parseFigmaSections(doc);
  const t = sections.flatMap((s) => s.texts).find((x) => x.chars === 'Initial Consultation');
  assert.deepEqual(t.box, { left: 483, top: 100, width: 895, height: 157 });
});

test('a Figma text with no box around it has none', () => {
  // The full-width background is a section, not a box anybody sized.
  const doc = node('FRAME', 'Page', 0, 0, 1651, 1000, {
    children: [
      node('GROUP', 'Immediate Response', 0, 0, 1651, 400, {
        children: [node('RECTANGLE', 'Background', 0, 0, 1651, 400, fill), text('Immediate Response', 316, 120)],
      }),
    ],
  });
  const { sections } = parseFigmaSections(doc);
  const t = sections.flatMap((s) => s.texts).find((x) => x.chars === 'Immediate Response');
  assert.equal(t.box, null);
});

/* ---------------- Runs stored before the change ---------------- */

const storedRow = (flags, description, extra = {}) => ({
  index: 0,
  compared: true,
  pageLabel: 'div — Three Simple Steps',
  flags,
  description,
  texts: [{ text: 'Initial Consultation', flags, leftPage: 483, leftFigma: 500 }],
  ...extra,
});

test('an old run loses its position sentence and keeps everything else', () => {
  const visual = {
    sections: {
      rows: [
        storedRow(
          ['colour', 'x'],
          'Text colour: Figma is #212936 but the page is #1a253f (3 of 3 texts). Text starts 17px further left than in Figma — "Initial Consultation" (483px vs 500px from the left edge) (3 of 3 texts, 1 differing another way).'
        ),
        storedRow(['x'], 'Text starts 16px further left than in Figma — "Call 24/7" (332px vs 348px from the left edge) (1 of 3 texts).'),
      ],
      flagged: 2,
    },
  };
  const out = withoutPositionFindings(visual);
  assert.deepEqual(out.sections.rows[0].flags, ['colour']);
  assert.equal(out.sections.rows[0].description, 'Text colour: Figma is #212936 but the page is #1a253f (3 of 3 texts).');
  assert.deepEqual(out.sections.rows[0].texts[0].flags, ['colour']);
  // A row whose only finding was position now passes.
  assert.deepEqual(out.sections.rows[1].flags, []);
  assert.equal(out.sections.rows[1].description, 'Matches the design.');
  assert.equal(out.sections.flagged, 1);
  // The stored run itself is not rewritten.
  assert.deepEqual(visual.sections.rows[1].flags, ['x']);
});

test('the workbook drops position findings and the "Content starts at" row', async () => {
  const visual = {
    figmaUrl: 'https://www.figma.com/design/abc/x?node-id=1-2',
    pageUrl: 'https://example.com/',
    sections: {
      rows: [
        storedRow(['x'], 'Text starts 17px further left than in Figma — "Initial Consultation" (483px vs 500px from the left edge).', {
          texts: [
            {
              text: 'Initial Consultation',
              flags: ['x'],
              leftPage: 483,
              leftFigma: 500,
              boxPage: { width: 895, height: 160 },
              boxFigma: { width: 895, height: 157 },
            },
          ],
        }),
      ],
      content: { pageWidth: 1268, figmaWidth: 1268, widthDiff: 0, pageLeft: 191, figmaLeft: 191, leftDiff: 0 },
    },
  };
  const wb = await buildWorkbook({ summary: {}, pages: [], functionality: [], externalLinks: [] }, visual, null);

  const summary = wb.getWorksheet('Summary');
  const metrics = [];
  summary.eachRow((r) => metrics.push(String(r.getCell(1).value)));
  assert.ok(metrics.includes('Content width'), 'the width stays');
  assert.equal(metrics.includes('Content starts at'), false);

  const sections = wb.getWorksheet('Sections');
  const descs = [];
  sections.eachRow((r) => descs.push(String(r.getCell('desc').value)));
  assert.ok(descs.includes('Matches the design.'), descs.join(' | '));
  assert.equal(descs.some((d) => /further left/.test(d)), false);

  const texts = wb.getWorksheet('Text elements');
  const header = texts.getRow(1).values.map(String);
  const boxCol = header.indexOf('Box P/F');
  assert.ok(boxCol > 0, header.join(', '));
  assert.equal(texts.getRow(2).getCell(boxCol).value, '895×160 / 895×157');
  assert.equal(texts.getRow(2).getCell('issue').value, 'OK');
});

/* ---------------- The page side, in a real browser ---------------- */

const FIXTURE = `<!doctype html><html><head><meta charset="utf-8"><style>
  body { margin: 0; font-family: sans-serif }
  section { background: #f3f9fb; padding: 80px 0; height: 600px }
  .card { background: #fff; width: 895px; height: 160px; margin: 0 auto; position: relative }
  .card h3 { margin: 0; padding: 30px 100px 0; font-size: 24px }
  .card a { display: inline-block; margin-left: 100px; background: #212936; color: #fff; padding: 16px 30px }
  .plain { width: 895px; margin: 40px auto 0; border-bottom: 1px solid #ccc; font-size: 16px }
  .acc { background: #2a3040; color: #fff; width: 465px; margin: 40px auto 0; padding: 20px }
  .acc .panel { display: none }
</style></head><body>
  <section>
    <div class="card"><h3>Initial Consultation</h3><a href="#">Call 24/7</a></div>
    <p class="plain">Protected by legal privilege from your very first call</p>
    <div class="acc"><h4>HMRC Interviews</h4><div class="panel"><p>Interviews by the HMRC can be used as evidence</p></div></div>
  </section>
</body></html>`;

let browserOpened = false;
// An open browser keeps the test process alive after the last test.
test.after(async () => {
  if (browserOpened) await (await getBrowser()).close().catch(() => {});
});

test('the page side finds the card and button a text sits in', async (t) => {
  try {
    await getBrowser();
    browserOpened = true;
  } catch {
    return t.skip('no Playwright browser installed');
  }
  const { sections } = await extractPageSections('data:text/html;charset=utf-8,' + encodeURIComponent(FIXTURE), 1440);
  const texts = sections.flatMap((s) => s.texts);
  const of = (s) => texts.find((x) => x.text === s);

  const heading = of('Initial Consultation');
  assert.ok(heading, texts.map((x) => x.text).join(' | '));
  assert.equal(heading.box.width, 895, 'the white card, not the full-width section');
  assert.equal(heading.box.height, 160);

  // A button draws its own box, and that is the one it is judged by.
  assert.equal(of('Call 24/7').box.height < 160, true, JSON.stringify(of('Call 24/7').box));

  // An underline is not a box, and the section background is full-bleed.
  assert.equal(of('Protected by legal privilege from your very first call').box, null);

  // A closed accordion's size is a state, not a stylesheet: drawn open in the
  // design, closed on the page, it is not a finding anybody can fix.
  assert.ok(of('HMRC Interviews'), 'the accordion heading is still a text');
  assert.equal(of('HMRC Interviews').box, null);
});
