// The design comparison as a Word document.
//
// A .docx is a zip of OOXML, and the ways it goes wrong are mostly invisible
// until somebody opens it in Word — so these tests unzip what was built and look
// inside, rather than asserting that a buffer exists.
//
// The one that matters most is the image type. docx 9 names each media part
// `<hash>.${options.type}`, so omitting `type` writes `<hash>.undefined` with no
// matching Content-Type, and Word answers with the "problems with the contents"
// dialog. It throws nothing and the buffer looks fine.
import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import sharp from 'sharp';
import { buildDesignDoc, findingSentences, sectionName, designDocFilename } from '../lib/designdoc.js';

const site = { name: 'Home Viewing Service' };
const run = { version: '0.5', started_at: '2026-09-25T08:14:02.311Z' };

const shot = async (tint = 60) =>
  (await sharp({ create: { width: 480, height: 200, channels: 3, background: { r: 200, g: 40, b: tint } } })
    .png()
    .toBuffer()).toString('base64');

/** Every visible string in the document, in order. */
async function textOf(buf) {
  const zip = await JSZip.loadAsync(buf);
  const xml = await zip.file('word/document.xml').async('string');
  return (xml.match(/<w:t[^>]*>([^<]*)<\/w:t>/g) || []).map((t) => t.replace(/<[^>]+>/g, '')).join(' ');
}

const mediaOf = async (buf) => {
  const zip = await JSZip.loadAsync(buf);
  return Object.keys(zip.files).filter((f) => f.startsWith('word/media/') && !f.endsWith('/'));
};

/* ---------------- The file Word has to open ---------------- */

test('every embedded image is named with a real extension', async () => {
  // The ship-breaker. Without `type` on ImageRun the part is <hash>.undefined,
  // no Content-Type is emitted for it, and Word refuses the document.
  // The whole-page diff image was removed from the document — rendered, it was a
  // wall of red that told a reader nothing. Only the per-finding crops remain,
  // and each one is the evidence for the sentence above it.
  const cropPng = await shot(200);
  const buf = await buildDesignDoc({
    site,
    run,
    visual: {
      figmaUrl: 'https://figma.com/design/x/Y',
      pageUrl: 'https://x.test/p',
      sections: {
        stackedReason: null,
        rows: [
          {
            index: 0,
            pageLabel: 'div — Hero',
            flags: ['colour'],
            annotatedPng: cropPng,
            texts: [{ text: 'Heading', flags: ['colour'], colourPage: '#414141', colourFigma: '#3f3f3f' }],
          },
        ],
      },
    },
  });

  const media = await mediaOf(buf);
  assert.equal(media.length, 1, 'the section crop, and no whole-page diff image');
  for (const m of media) {
    assert.ok(!m.endsWith('.undefined'), m);
    assert.match(m, /\.(jpg|jpeg|png)$/, m);
  }
  assert.equal(buf.slice(0, 2).toString(), 'PK', 'it is a zip');
});

test('a stored whole-page diff image is not put in the document', async () => {
  // It led the document until it was seen rendered: most of a page is red in a
  // pixel diff, which is not something a reader can act on, and it was the
  // largest thing in the file. Still stored, still in the workbook.
  //
  // Asserted on the built file rather than on the source — grepping for the
  // field name matches the comment explaining why it is absent.
  const diffPng = await shot(10);
  const cropPng = await shot(240);
  const buf = await buildDesignDoc({
    site,
    run,
    visual: {
      figmaUrl: 'f',
      pageUrl: 'https://x.test/p',
      diffPng, // present, and must be ignored
      sections: {
        stackedReason: null,
        rows: [
          {
            index: 0,
            pageLabel: 'div — Hero',
            flags: ['colour'],
            annotatedPng: cropPng,
            texts: [{ text: 't', flags: ['colour'], colourPage: '#414141', colourFigma: '#3f3f3f' }],
          },
        ],
      },
    },
  });

  assert.equal((await mediaOf(buf)).length, 1, 'only the section crop was embedded');
  assert.ok(!/Where the page and the design differ/.test(await textOf(buf)));
});

test('the document is small enough to survive the trip through Drive', async () => {
  // The crops are lossless PNGs of photographic content; re-encoding is what
  // keeps a twenty-finding document from being tens of megabytes.
  const png = await shot();
  const rows = Array.from({ length: 12 }, (_, i) => ({
    index: i,
    pageLabel: `div — Section ${i}`,
    flags: ['colour'],
    annotatedPng: png,
    texts: [{ text: 't', flags: ['colour'], colourPage: '#414141', colourFigma: '#3f3f3f' }],
  }));
  const buf = await buildDesignDoc({
    site,
    run,
    visual: { figmaUrl: 'f', pageUrl: 'https://x.test/p', diffPng: png, sections: { rows, stackedReason: null } },
  });
  assert.ok(buf.length < 4 * 1024 * 1024, `twelve findings came to ${(buf.length / 1024 / 1024).toFixed(1)}MB`);
});

/* ---------------- What it says when there is nothing to say ---------------- */

test('each empty case says which one it is', async () => {
  const cases = [
    [null, /did not compare the page against a design/],
    [{ error: 'no Figma token is configured', figmaUrl: 'f', pageUrl: 'p' }, /did not run: no Figma token/],
    [
      { figmaUrl: 'f', pageUrl: 'p', sections: { rows: [{ index: 0, flags: [], texts: [] }], stackedReason: null } },
      /No differences were found/,
    ],
  ];
  for (const [visual, expected] of cases) {
    const text = await textOf(await buildDesignDoc({ visual, site, run }));
    assert.match(text, expected);
  }
});

test('a withheld geometry comparison is stated, not left blank', async () => {
  // A column of — with nothing explaining it reads as "no difference found".
  const reason = 'Section height and gap were not compared: 1 layer is taller than the frame itself.';
  const text = await textOf(
    await buildDesignDoc({
      site,
      run,
      visual: { figmaUrl: 'f', pageUrl: 'p', sections: { rows: [{ index: 0, flags: [], texts: [] }], stackedReason: reason } },
    })
  );
  assert.match(text, /height and gap were not compared/);
});

test('a finding with no screenshot says so rather than leaving a gap', async () => {
  // annotatedPng is null both when the crop threw and when storage re-encoding
  // failed, so the test is on the image, not on annotateError.
  const text = await textOf(
    await buildDesignDoc({
      site,
      run,
      visual: {
        figmaUrl: 'f',
        pageUrl: 'p',
        sections: {
          stackedReason: null,
          rows: [
            {
              index: 0,
              pageLabel: 'div — Hero',
              flags: ['colour'],
              annotatedPng: null,
              texts: [{ text: 't', flags: ['colour'], colourPage: '#414141', colourFigma: '#3f3f3f' }],
            },
          ],
        },
      },
    })
  );
  assert.match(text, /No screenshot available/);
});

/* ---------------- The sentences ---------------- */

const row = (over = {}) => ({ index: 0, pageLabel: 'div — How it works', flags: [], texts: [], ...over });

test('a stored horizontal finding no longer produces a sentence', () => {
  // Runs recorded before the position check was retired carry the flag. The
  // document must not keep reporting what the comparison no longer checks.
  const sentences = findingSentences(
    row({
      flags: ['x'],
      texts: [{ text: 'CHECK HOME VIEWING AVAILABILITY', flags: ['x'], leftPage: 776, leftFigma: 258 }],
    }),
    0
  );
  assert.deepEqual(sentences, []);
});

test('a box finding names the text, both sizes, and how many boxes differ', () => {
  const card = (text, top) => ({
    text,
    flags: ['box'],
    boxPage: { width: 895, height: 180 + top },
    boxFigma: { width: 895, height: 157 },
    boxRect: { left: 483, top, width: 895, height: 180 + top },
  });
  const [one] = findingSentences(row({ flags: ['box'], texts: [card('Initial Consultation', 0)] }), 0);
  assert.equal(one, 'In the “How it works” section, the box around “Initial Consultation” is 895×180px where the design has 895×157px.');

  const [two] = findingSentences(
    row({ flags: ['box'], texts: [card('Initial Consultation', 0), card('Strategic Defence Planning', 40)] }),
    0
  );
  // Worded from the one furthest out.
  assert.match(two, /“Strategic Defence Planning” is 895×220px/);
  assert.match(two, /\(2 boxes differ\)/);
});

test('a font finding names the family, not the CSS stack', () => {
  const [sentence] = findingSentences(
    row({ flags: ['font'], texts: [{ text: 't', flags: ['font'], fontPage: '"linotype-sabon", Arial, sans-serif', fontFigma: 'Sabon LT Pro' }] }),
    0
  );
  assert.match(sentence, /uses linotype-sabon where the design specifies Sabon LT Pro/);
  assert.ok(!sentence.includes('sans-serif'), sentence);
});

test('geometry is only stated when it was actually measured', () => {
  // heightFigma is the string '—' when the frame could not be read as a stack.
  // Printing that would produce "120px taller than the design (300px against —)".
  const withheld = findingSentences(row({ flags: ['height'], heightPage: 300, heightFigma: '—' }), 0);
  assert.deepEqual(withheld, []);

  const measured = findingSentences(row({ flags: ['height'], heightPage: 300, heightFigma: 250 }), 0);
  assert.match(measured[0], /50px taller than the design \(300px against 250px\)/);
});

test('a section with no usable heading is still named', () => {
  assert.match(sectionName({ pageLabel: 'div — Hero copy' }, 0), /the “Hero copy” section/);
  // A heading cut at 40 characters is trimmed back to a word, not shipped mid-word.
  const long = sectionName({ pageLabel: 'div — Everything you need to run your business' .slice(0, 46) }, 0);
  assert.ok(!/busin”/.test(long), long);
  assert.match(long, /…” section/);
  // Nothing to go on: the ordinal, rather than a blank.
  assert.match(sectionName({ pageLabel: 'div', figmaName: '—' }, 3), /the 4th section down the page/);
});

test('the filename is safe on every filesystem', () => {
  // started_at is an ISO timestamp; its colons would stop Windows saving the file.
  const name = designDocFilename('https://www.example.com/page', '0.4', '2026-09-25T08:14:02.311Z');
  assert.ok(!name.includes(':'), name);
  assert.match(name, /^design-comparison-example\.com-2026-09-25-v0\.4\.docx$/);
});

test('a comparison that matched nothing says so instead of reporting no differences', async () => {
  // Measured: a link to a background rectangle matched none of 10 sections and the report read as a pass.
  const rows = Array.from({ length: 10 }, (_, i) => ({ index: i, compared: false, flags: [], texts: [] }));
  const text = await textOf(await buildDesignDoc({ site, run, visual: { figmaUrl: 'f', pageUrl: 'p', sections: { rows, stackedReason: null } } }));
  assert.match(text, /Nothing was compared/);
  assert.doesNotMatch(text, /No differences were found/);
});

test('a partly compared page says how much of it was compared', async () => {
  const rows = [
    { index: 0, compared: true, flags: [], texts: [] },
    { index: 1, compared: false, flags: [], texts: [] },
  ];
  const text = await textOf(await buildDesignDoc({ site, run, visual: { figmaUrl: 'f', pageUrl: 'p', sections: { rows, stackedReason: null } } }));
  assert.match(text, /1 of the page(&apos;|')s 2 sections were compared/);
});
