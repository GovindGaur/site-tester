// Design Match findings are run issues: counted, and tracked as new, fixed or still open between versions.
import test from 'node:test';
import assert from 'node:assert/strict';
import { designIssueList, findingSentences } from '../lib/designdoc.js';
import { atomicIssues, diffIssues } from '../lib/issues.js';
import { collectIssues } from '../lib/report.js';

const row = (over = {}) => ({
  index: 0,
  compared: true,
  pageLabel: 'section — Up to 20% off',
  figmaName: 'Hero',
  flags: ['font'],
  texts: [{ text: 'Ottoman Beds', figmaText: 'Ottoman Beds', flags: ['font'], fontPage: 'effra-cc, sans-serif', fontFigma: 'Elza Text' }],
  ...over,
});
const visualOf = (rows) => ({ pageUrl: 'https://shop.test/', sections: { rows, compared: rows.length } });

test('each sentence of the Word report is one issue, worded the same', () => {
  const rows = [
    row(),
    row({ index: 1, pageLabel: 'section — Better sleep', figmaName: 'Panel', flags: ['height'], texts: [], heightPage: 1028, heightFigma: 877 }),
  ];
  const issues = designIssueList(visualOf(rows));
  assert.deepEqual(issues.map((i) => i.detail), [...findingSentences(rows[0], 0), ...findingSentences(rows[1], 1)]);
  assert.ok(issues.every((i) => i.type === 'Design difference' && i.url === 'https://shop.test/'));
});

test('sections that were not compared, or matched, raise nothing', () => {
  assert.deepEqual(designIssueList(visualOf([row({ compared: false }), row({ flags: [], texts: [] })])), []);
  assert.deepEqual(designIssueList({ error: 'Figma API 403' }), []);
  assert.deepEqual(designIssueList(null), []);
});

test('the key is the design side, so another carousel slide showing does not make it a new issue', () => {
  const a = designIssueList(visualOf([row({ pageLabel: 'section — Up to 20% off' })]));
  const b = designIssueList(visualOf([row({ pageLabel: 'section — Crafted in Britain' })]));
  assert.equal(a[0].key, b[0].key);
});

const runOf = (visual, design = true) => ({
  pages: [{ url: 'https://shop.test/', ok: true }],
  checks: { crawl: true, pageAudit: false, ...(design ? { design: true } : {}) },
  visual: { ...visual, issues: designIssueList(visual) },
});

test('they are counted with the run, and on the Issues sheet', () => {
  const run = runOf(visualOf([row()]));
  assert.equal(atomicIssues(run).length, 1);
  assert.equal(collectIssues(run.pages, [], [], run.visual.issues).length, 1);
});

test('between two compared runs they are new, fixed or still open', () => {
  const before = runOf(visualOf([row()]));
  const after = runOf(visualOf([row({ flags: [], texts: [] })]));
  const fixed = diffIssues(atomicIssues(before), atomicIssues(after), { prevChecks: before.checks, currChecks: after.checks });
  assert.equal(fixed.fixed.length, 1);
  const added = diffIssues(atomicIssues(after), atomicIssues(before), { prevChecks: after.checks, currChecks: before.checks });
  assert.equal(added.added.length, 1);
});

test('a run from before design findings were issues does not make them all new', () => {
  const now = runOf(visualOf([row()]));
  const diff = diffIssues([], atomicIssues(now), { prevChecks: { crawl: true, pageAudit: false }, currChecks: now.checks });
  assert.equal(diff.added.length, 0);
  assert.equal(diff.ongoing.length, 1);
});

test('a run whose comparison failed does not mark the last findings fixed', () => {
  const before = runOf(visualOf([row()]));
  const failed = { pages: before.pages, checks: { crawl: true, pageAudit: false }, visual: { error: 'Figma API 403' } };
  const diff = diffIssues(atomicIssues(before), atomicIssues(failed), { prevChecks: before.checks, currChecks: failed.checks });
  assert.equal(diff.fixed.length, 0);
});

test('the dashboard view carries the same findings as the Word report, and says how much was compared', async () => {
  const { designFindingsView } = await import('../lib/designdoc.js');
  const rows = [row({ annotatedPng: 'iVBORw0KGgo=' }), row({ index: 1, compared: false, flags: [], texts: [] })];
  const view = designFindingsView({ ...visualOf(rows), sections: { rows, stackedReason: 'Held back for 1 section.' } });
  assert.equal(view.error, null);
  assert.equal(view.sectionsTotal, 2);
  assert.equal(view.sectionsCompared, 1);
  assert.equal(view.note, 'Held back for 1 section.');
  assert.deepEqual(view.findings.map((f) => [f.index, f.sentences, f.hasShot]), [[0, findingSentences(rows[0], 0), true]]);
  assert.match(designFindingsView({ error: 'Figma API 403' }).error, /403/);
});

test('a missing design section is a finding in the report, the dashboard and the issue list', async () => {
  const { missingFindings, designFindingsView } = await import('../lib/designdoc.js');
  const rows = [row({ flags: [], texts: [], pageLabel: 'section — Free Samples' }), row({ index: 1, flags: [], texts: [], pageLabel: 'section — You might also like' })];
  const visual = { pageUrl: 'https://shop.test/', sections: { rows, compared: 2, missing: [{ name: 'Group 2443', heading: 'What our customers say', y: 2590, height: 805, after: 0, before: 1 }] } };
  const [m] = missingFindings(visual);
  assert.equal(m.text, 'The design has a “What our customers say” section between the “Free Samples” section and the “You might also like” section that is not on the page.');
  assert.deepEqual(designIssueList(visual).map((i) => i.detail), [m.text]);
  assert.deepEqual(designFindingsView(visual).findings.map((f) => [f.index, f.sentences]), [[-1, [m.text]]]);
});
