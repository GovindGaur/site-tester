// One threshold decides five separate things a client reads: whether a "Slow
// load" issue exists, the count in the run summary, the Excel issue rows, the
// amber cell on the Pages sheet, and the Slow Pages tab in both the workbook
// and the Google Sheet. They used to be five hand-written `3000`s, so they
// could disagree — and a summary saying "Slow pages: 0" above a list of three
// slow pages is worse than either number alone, because each half looks right.
//
// These tests drive the real functions at the boundaries of the threshold
// rather than reading the source, so they answer "do these agree?" rather than
// "is the same literal present?".
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

import { SLOW_PAGE_MS, slowPageLabel } from '../lib/thresholds.js';
import { atomicIssues } from '../lib/issues.js';
import { collectIssues } from '../lib/report.js';

/** A crawled page record, at whatever load time the test needs. */
const pageAt = (loadMs, url = 'https://x.test/p') => ({
  url,
  ok: true,
  status: 200,
  loadMs,
  brokenImages: [],
  jsErrors: [],
});

const slowIssues = (loadMs) => atomicIssues({ pages: [pageAt(loadMs)] }).filter((i) => i.key.startsWith('slow|'));
const slowRows = (loadMs) => collectIssues([pageAt(loadMs)], [], []).filter((r) => r.type === 'Slow load');

test('the threshold is 4000ms', () => {
  // Stated outright: this is the number that was asked for, and a change to it
  // should be a deliberate edit to a test, not a silent drift.
  assert.equal(SLOW_PAGE_MS, 4000);
});

test('a page is slow only once it is over the threshold, not at it', () => {
  // The comparison is `>` in every module. At exactly the threshold a page is
  // not yet slow, which is what the ">4s" label promises.
  assert.equal(slowIssues(SLOW_PAGE_MS - 1).length, 0, 'just under must not be reported');
  assert.equal(slowIssues(SLOW_PAGE_MS).length, 0, 'exactly at the threshold is not over it');
  assert.equal(slowIssues(SLOW_PAGE_MS + 1).length, 1, 'just over must be reported');
});

test('a page that used to be slow at 3000ms no longer is', () => {
  // The actual behaviour change. 3500ms was a finding before and is not one
  // now; 4500ms was and still is.
  assert.equal(slowIssues(3500).length, 0);
  assert.equal(slowIssues(4500).length, 1);
});

test('the issue text carries the measured time, not the threshold', () => {
  const [issue] = slowIssues(7200);
  assert.equal(issue.type, 'Slow load');
  assert.match(issue.detail, /7200/, 'the client needs the page’s own number');
  // Keyed on the page alone — see the note in lib/issues.js. A key carrying the
  // millisecond count would retire and re-raise itself on every run.
  assert.equal(issue.key, 'slow|https://x.test/p');
});

test('the workbook rows agree with the issue list, page for page', () => {
  // The bug this prevents: lib/report.js and lib/issues.js each holding their
  // own copy of the number, so a page appears in one and not the other.
  for (const ms of [0, 2999, 3000, 3500, SLOW_PAGE_MS - 1, SLOW_PAGE_MS, SLOW_PAGE_MS + 1, 9000]) {
    assert.equal(
      slowRows(ms).length,
      slowIssues(ms).length,
      `at ${ms}ms the Excel rows and the issue list disagree`
    );
  }
});

test('the summary label states the threshold it actually uses', () => {
  // "Slow pages (>3s)" sat beside a `> 3000` as two independent strings. Now the
  // heading is derived, so a heading that lies is not reachable.
  assert.equal(slowPageLabel(), '>4s');
  assert.match(slowPageLabel(), /^>[\d.]+s$/);
  const seconds = Number(slowPageLabel().slice(1, -1));
  assert.equal(seconds * 1000, SLOW_PAGE_MS, 'the label and the threshold must be the same number');
});

test('nothing in lib/ still compares loadMs against a hand-written number', () => {
  // The guard that matters. Twelve call sites read this constant; a thirteenth
  // written as a literal would work, pass every behaviour test above, and
  // quietly disagree with the other twelve the next time the threshold moves.
  const offenders = [];
  for (const file of readdirSync(new URL('../lib', import.meta.url))) {
    if (!file.endsWith('.js') || file === 'thresholds.js') continue;
    const src = readFileSync(new URL(`../lib/${file}`, import.meta.url), 'utf8');
    src.split('\n').forEach((line, i) => {
      if (line.trim().startsWith('//') || line.trim().startsWith('*')) return;
      // `loadMs` compared to a bare number, in either order.
      if (/loadMs\s*(\?\?\s*\d+\s*\)?)?\s*[<>]=?\s*\d/.test(line) || /\d+\s*[<>]=?\s*[\w.?\s()]*loadMs/.test(line)) {
        offenders.push(`lib/${file}:${i + 1}  ${line.trim()}`);
      }
    });
  }
  assert.deepEqual(offenders, [], `use SLOW_PAGE_MS from lib/thresholds.js instead:\n${offenders.join('\n')}`);
});

test('the kilobyte thresholds were not swept up with the millisecond ones', () => {
  // lib/evidence.js carries `perf.totalKB > 3000` — page *weight*, which shares
  // the number 3000 with the old load-time threshold and means something else
  // entirely. A find-and-replace would have turned the heavy-page note into a
  // 4MB one without anyone deciding that.
  const src = readFileSync(new URL('../lib/evidence.js', import.meta.url), 'utf8');
  assert.match(src, /totalKB \|\| 0\) > 3000/, 'the heavy-page note must still be 3000 KB');
  assert.match(src, /totalKB \|\| 0\) <= 3000/, 'the page-weight evidence step must still be 3000 KB');
  assert.ok(!/totalKB[^\n]*SLOW_PAGE_MS/.test(src), 'page weight must not read the load-time threshold');
});
