// `<img src="">` must not reach anybody, from either direction.
//
// Off a real site: seven "broken images", six of which were an empty placeholder
// tag in a swatch popup. A browser resolves an empty src against the document,
// so the crawl recorded the *page's own URL* as the image address and each row
// read "Broken image — <this very page>". Seven pages were checked against that
// and nothing was missing from any of them, while the one image that genuinely
// answered 400 sat among them, indistinguishable.
//
// Fixing it needs two halves, and this file exists because the second is the one
// nobody would think of:
//
//   1. the crawl stops recording them          (lib/tester.js, lib/issues.js)
//   2. reads hide the ones already stored      (db.getRunIssues)
//
// Without the second, the first run after the change compares a filtered list
// against an unfiltered one — and reports six of them as *fixed*. That is worse
// than the bug it replaces: a stray row is noise, but "6 fixed" tells somebody
// their site improved when nobody touched it.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = new URL('..', import.meta.url);

const PAGE = 'https://shop.test/collections/leather';
const EMPTY_SRC_KEY = `img|${PAGE}|${PAGE}`;
const REAL_KEY = `img|${PAGE}|https://shop.test/gone.png`;

const tempDbs = [];
test.after(() => {
  for (const f of tempDbs) fs.rmSync(f, { force: true });
});

/**
 * Drive lib/db.js against a database of its own, in a process of its own.
 *
 * A child rather than an import, for the reason spelled out in
 * test/user-email-migration.test.js: openDb() caches its connection in a
 * module-level variable, so a second call in this process would hand back the
 * first database whatever file it was given.
 */
function withDb(body) {
  const file = path.join(
    fs.mkdtempSync(path.join(os.tmpdir(), 'empty-src-')),
    'data.db'
  );
  tempDbs.push(file);
  const script = `
    const db = await import(${JSON.stringify(new URL('lib/db.js', ROOT).href)});
    const { diffIssues } = await import(${JSON.stringify(new URL('lib/issues.js', ROOT).href)});
    db.openDb(process.env.DB_FILE);
    ${body}
  `;
  const out = execFileSync(
    process.execPath,
    ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', script],
    { cwd: fileURLToPath(ROOT), env: { ...process.env, DB_FILE: file }, encoding: 'utf8' }
  );
  return JSON.parse(out);
}

// A run holding both kinds of finding, written the way a crawl from before the
// change left them.
const seed = `
  const site = db.createSite({ name: 'Shop', url: 'https://shop.test' });
  const mkRun = (version) => db.startRun(site.id, 'manual', { version });
`;

test('a stored empty-src issue is not handed out by getRunIssues', () => {
  const out = withDb(`
    ${seed}
    const runId = mkRun('0.1');
    db.saveRunIssues(runId, [
      { key: ${JSON.stringify(EMPTY_SRC_KEY)}, type: 'Broken image', url: ${JSON.stringify(PAGE)}, detail: ${JSON.stringify(PAGE)} },
      { key: ${JSON.stringify(REAL_KEY)}, type: 'Broken image', url: ${JSON.stringify(PAGE)}, detail: 'https://shop.test/gone.png' },
      { key: 'seo|' + ${JSON.stringify(PAGE)} + '|missing-h1', type: 'SEO', url: ${JSON.stringify(PAGE)}, detail: 'No H1' },
    ]);
    process.stdout.write(JSON.stringify(db.getRunIssues(runId)));
  `);

  assert.deepEqual(
    out.map((i) => i.key),
    [REAL_KEY, `seo|${PAGE}|missing-h1`],
    'the empty-src row is filtered, the real image and the SEO finding are not'
  );
});

test('the first run after the change reports no phantom fix', () => {
  // The whole point of filtering on read rather than only at the crawl. The old
  // run still holds the empty-src rows; the new one never recorded them.
  const out = withDb(`
    ${seed}
    const before = mkRun('0.1');
    db.saveRunIssues(before, [
      { key: ${JSON.stringify(EMPTY_SRC_KEY)}, type: 'Broken image', url: ${JSON.stringify(PAGE)}, detail: ${JSON.stringify(PAGE)} },
      { key: ${JSON.stringify(REAL_KEY)}, type: 'Broken image', url: ${JSON.stringify(PAGE)}, detail: 'https://shop.test/gone.png' },
    ]);
    const after = mkRun('0.2');
    db.saveRunIssues(after, [
      { key: ${JSON.stringify(REAL_KEY)}, type: 'Broken image', url: ${JSON.stringify(PAGE)}, detail: 'https://shop.test/gone.png' },
    ]);
    const diff = diffIssues(db.getRunIssues(before), db.getRunIssues(after));
    process.stdout.write(JSON.stringify({
      added: diff.added.length,
      fixed: diff.fixed.length,
      ongoing: diff.ongoing.length,
    }));
  `);

  assert.deepEqual(out, { added: 0, fixed: 0, ongoing: 1 }, 'nothing was fixed, because nothing changed');
});

test('a genuinely repaired image still reports as fixed', () => {
  // The guard must not be so broad that it also swallows real progress.
  const out = withDb(`
    ${seed}
    const before = mkRun('0.1');
    db.saveRunIssues(before, [
      { key: ${JSON.stringify(REAL_KEY)}, type: 'Broken image', url: ${JSON.stringify(PAGE)}, detail: 'https://shop.test/gone.png' },
    ]);
    const after = mkRun('0.2');
    db.saveRunIssues(after, []);
    const diff = diffIssues(db.getRunIssues(before), db.getRunIssues(after));
    process.stdout.write(JSON.stringify({ fixed: diff.fixed.map((i) => i.key) }));
  `);

  assert.deepEqual(out, { fixed: [REAL_KEY] });
});
