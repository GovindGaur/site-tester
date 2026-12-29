// Where the comparison gets its width from.
//
// The Compare view used to ask for a viewport width in a dropdown. It now reads
// one off the Figma frame, which makes these three pure functions load-bearing
// in a way they were not before: parseFigmaTarget decides which frame is asked
// about, parseFigmaSections decides how wide it says it is, and
// MAX_VIEWPORT_WIDTH decides whether that number is a viewport at all.
//
// A wrong answer here is not a crash. It is a browser opened at the wrong width,
// every section flagged for a difference that is only the width, and a result
// that looks like a broken page. That is the failure worth pinning down.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFigmaTarget } from '../lib/visualdiff.js';
import {
  MAX_VIEWPORT_WIDTH,
  compareSections,
  fetchFigmaFileNodes,
  parseFigmaSections,
} from '../lib/sections.js';

// A frame as the Figma nodes API returns it: absolute coordinates, so the frame
// itself is rarely at the origin and child offsets have to be taken relative to
// it.
const frame = (width, height, children = []) => ({
  name: 'Heylo Case Study',
  absoluteBoundingBox: { x: 120, y: 340, width, height },
  children,
});

const section = (y, height, text) => ({
  name: 'Section',
  visible: true,
  absoluteBoundingBox: { x: 120, y, width: 1920, height },
  children: text
    ? [{ type: 'TEXT', characters: text, style: { fontFamily: 'Inter', fontSize: 48 }, fills: [] }]
    : [],
});

test('the frame reports its own width, whatever it sits at on the canvas', () => {
  const { frameWidth, frameHeight } = parseFigmaSections(frame(1920, 12524));
  assert.equal(frameWidth, 1920);
  assert.equal(frameHeight, 12524);
});

test('section geometry is relative to the frame, not the canvas', () => {
  // The frame starts at y=340. A section drawn at y=340 is at the very top of
  // the design, not 340px down it — get this wrong and every gap is off by the
  // frame's position on the canvas, which is arbitrary.
  const { sections } = parseFigmaSections(frame(1920, 2000, [section(340, 600, 'Hero'), section(1040, 500, 'Next')]));
  assert.equal(sections[0].y, 0);
  assert.equal(sections[0].gapAbove, 0);
  assert.equal(sections[1].y, 700);
  assert.equal(sections[1].gapAbove, 100); // 700 - (0 + 600)
});

test('a node with no box does not report a width to capture at', () => {
  // Reached by linking a page rather than a frame. The endpoint turns a zero
  // width into a refusal; what matters here is that it does not invent one.
  assert.equal(parseFigmaSections({ name: 'Page 1' }).frameWidth, 0);
});

test('2560 is a viewport and 2561 is not', () => {
  // The boundary is the whole rule, so it is stated rather than implied: a QHD
  // monitor is exactly 2560 across and must still compare.
  assert.equal(MAX_VIEWPORT_WIDTH, 2560);
  assert.equal(parseFigmaSections(frame(2560, 1440)).frameWidth <= MAX_VIEWPORT_WIDTH, true);
  assert.equal(parseFigmaSections(frame(2880, 1440)).frameWidth <= MAX_VIEWPORT_WIDTH, false);
});

test('a design link names its file and frame', () => {
  // The shape Figma's "Copy link" produces today. node-id arrives dash-separated
  // and the API wants colons.
  const { fileKey, nodeId } = parseFigmaTarget(
    'https://www.figma.com/design/NOaPY6miGnpthcrLSuMgSW/Heylo?node-id=22121-834&m=dev'
  );
  assert.equal(fileKey, 'NOaPY6miGnpthcrLSuMgSW');
  assert.equal(nodeId, '22121:834');
});

test('the older link shapes still name their file', () => {
  for (const kind of ['file', 'proto', 'design', 'board']) {
    const { fileKey } = parseFigmaTarget(`https://www.figma.com/${kind}/abc123XYZ/Name?node-id=1-2`);
    assert.equal(fileKey, 'abc123XYZ', `${kind} links should still parse`);
  }
});

test('a link to no particular frame yields no frame', () => {
  const { fileKey, nodeId } = parseFigmaTarget('https://www.figma.com/files/recent');
  assert.equal(fileKey, null);
  assert.equal(nodeId, null);
});

// ---- What the flagged count is out of ------------------------------------
//
// Sections pair by heading text. A page section with no heading never matches,
// so it is skipped — and a skipped row carries no flags, exactly like a row that
// passed. Measured on simuldigital.co.uk/case-study/heylo: 6 of 14 sections have
// heading text, so 8 were never examined and the bar still read "0 of 14 differ".

const pageSec = (label, headingText, height, gapAbove = 0) => ({
  index: 0,
  label,
  top: 0,
  left: 0,
  height,
  width: 1920,
  gapAbove,
  heading: headingText ? { fontFamily: 'Inter', fontSize: '48px' } : null,
  headingText,
  headingRect: null,
  body: null,
});

const figmaSec = (name, chars, height, gapAbove = 0) => ({
  index: 0,
  name,
  y: 0,
  width: 1920,
  height,
  gapAbove,
  heading: { chars, fontFamily: 'Inter', fontSize: 48 },
  texts: [{ chars, fontFamily: 'Inter', fontSize: 48, fontWeight: 400, color: '', lineHeight: null }],
});

test('a section with no heading is skipped, not passed', () => {
  const rows = compareSections([pageSec('div .wp-block-group', '', 959)], [figmaSec('Hero', 'Hero', 959)]);
  assert.equal(rows.rows[0].compared, false);
  assert.equal(rows.rows[0].flags.length, 0, 'a skip must not invent flags');
  assert.match(rows.rows[0].description, /Not compared/);
  assert.equal(rows.compared, 0);
});

test('the compared count is what the flagged count is out of', () => {
  // The shape of the real page: some headings match, most sections have none.
  const page = [
    pageSec('header', '', 133),
    pageSec('div — Heylo', 'Heylo', 404),
    pageSec('div .wp-block-group', '', 959),
    pageSec('div .wp-block-group', '', 393),
    pageSec('section', 'SAY HELLO', 1148),
  ];
  const figma = [figmaSec('Hero', 'Heylo', 404), figmaSec('Contact', 'SAY HELLO', 1148)];

  const out = compareSections(page, figma);
  assert.equal(out.rows.length, 5);
  assert.equal(out.compared, 2, 'only the two with matching heading text were checked');
  assert.equal(out.rows.filter((r) => r.compared === false).length, 3);
  // The three skipped rows carry no flags — which is precisely why reporting
  // "0 of 5" instead of "0 of 2 compared · 3 not matched" reads as a pass.
  assert.equal(out.rows.filter((r) => r.flags.length).length, 0);
});

test('a matched section that really differs still flags', () => {
  // The skip path must not swallow real findings: same heading text, wildly
  // different height.
  const out = compareSections([pageSec('section', 'SAY HELLO', 1600)], [figmaSec('Contact', 'SAY HELLO', 1000)]);
  assert.equal(out.compared, 1);
  assert.equal(out.rows[0].flags.includes('height'), true);
  assert.match(out.rows[0].description, /Section height/);
});

test('the node fetch refuses before it reaches the network', async () => {
  // Each of these used to travel to Figma as the literal string "null" and come
  // back a 404, which reads as "your frame is gone" rather than "that link was
  // not a frame link". No fetch is mocked here on purpose: if a guard regresses,
  // this test makes a real network call and fails on the message instead.
  await assert.rejects(
    () => fetchFigmaFileNodes({ fileKey: 'k', nodeId: '1:2', token: '' }),
    /No Figma access token/
  );
  await assert.rejects(
    () => fetchFigmaFileNodes({ fileKey: null, nodeId: '1:2', token: 't' }),
    /file key/
  );
  await assert.rejects(
    () => fetchFigmaFileNodes({ fileKey: 'k', nodeId: null, token: 't' }),
    /node-id/
  );
});
