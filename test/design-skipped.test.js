// A Design Match run that never compared the page against its design says so.
//
// Measured on hf4you: the product page's Figma link pointed at a single
// rectangle, so the comparison refused to run — rightly — and said why in the
// run log and in the Word document. The sites table said "ISSUES FOUND · 1",
// from a broken external link, and nothing on the row hinted that the design had
// never been opened. It read as a verdict on the design.
//
// The flag is read off the run's own recorded checks, the same way
// is_design_match is: pageAudit is false for Design Match and only Design Match,
// and design is set only when at least one section was compared.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = new URL('..', import.meta.url);

const tempDbs = [];
test.after(() => {
  for (const f of tempDbs) fs.rmSync(path.dirname(f), { recursive: true, force: true });
});

/** lib/db.js against a database of its own, in a child: openDb() caches its connection. See test/empty-image-src.test.js. */
function withDb(body) {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'design-skipped-')), 'data.db');
  tempDbs.push(file);
  const script = `
    const db = await import(${JSON.stringify(new URL('lib/db.js', ROOT).href)});
    db.openDb(process.env.DB_FILE);
    ${body}
  `;
  const out = execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', script], {
    cwd: fileURLToPath(ROOT),
    env: { ...process.env, DB_FILE: file },
    encoding: 'utf8',
  });
  return JSON.parse(out);
}

const finish = (checks) => `
  {
    const runId = db.startRun(site.id, 'manual', { version: String(n++) });
    db.finishRun(runId, { summary: { overall: 'ISSUES FOUND' }, checks: ${JSON.stringify(checks)} }, 1, null);
  }
`;

const DESIGN_MATCH = { crawl: true, pageAudit: false, func: false, external: true, seo: true };

test('a Design Match run that compared nothing is flagged, in the table and in the history', () => {
  const out = withDb(`
    const site = db.createSite({ name: 'Product page', url: 'https://shop.test/p' });
    let n = 1;
    ${finish(DESIGN_MATCH)}
    console.log(JSON.stringify({ site: db.getSite(site.id), runs: db.listRuns(site.id) }));
  `);
  assert.equal(out.site.last_design_skipped, 1);
  assert.equal(out.runs[0].design_skipped, 1);
});

test('one that compared the design, or a crawl that never had one, is not', () => {
  const out = withDb(`
    const site = db.createSite({ name: 'Shop', url: 'https://shop.test' });
    let n = 1;
    ${finish({ crawl: true, pageAudit: true, func: true })}
    ${finish({ ...DESIGN_MATCH, design: true })}
    console.log(JSON.stringify({ site: db.getSite(site.id), runs: db.listRuns(site.id) }));
  `);
  assert.ok(!out.site.last_design_skipped, 'the latest run compared its design');
  assert.deepEqual(
    out.runs.map((r) => !!r.design_skipped),
    [false, false],
    'and a full crawl is not a Design Match run at all'
  );
});

test('a run still going, with nothing recorded yet, is not flagged', () => {
  const out = withDb(`
    const site = db.createSite({ name: 'Shop', url: 'https://shop.test' });
    db.startRun(site.id, 'manual', { version: '0.1' });
    console.log(JSON.stringify({ site: db.getSite(site.id), runs: db.listRuns(site.id) }));
  `);
  assert.ok(!out.site.last_design_skipped);
  assert.ok(!out.runs[0].design_skipped);
});
