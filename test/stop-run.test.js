// Pausing or deleting a site stops its run.
//
// Both used to change only the site row. The crawl already in flight never
// looked at it again, so a site caught in a URL trap kept its Chromium busy —
// and the one-at-a-time queue blocked behind it — after it was paused, and
// after it was deleted.

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { chromium } from 'playwright';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stop-run-'));
process.env.DB_FILE = path.join(dir, 'data.db');
const db = await import('../lib/db.js');
const runner = await import('../lib/runner.js');
const { runTests } = await import('../lib/tester.js');

let browserUsable = null;
async function browserAvailable() {
  if (browserUsable === null) {
    try {
      const b = await chromium.launch({ headless: true });
      await b.close();
      browserUsable = true;
    } catch {
      browserUsable = false;
    }
  }
  return browserUsable;
}

// A site with no end: every page links to two more.
function startEndlessSite() {
  const server = http.createServer((req, res) => {
    const n = parseInt(req.url.slice(1), 10) || 0;
    res
      .writeHead(200, { 'content-type': 'text/html' })
      .end(`<!doctype html><title>${n}</title><a href="/${2 * n + 1}">a</a><a href="/${2 * n + 2}">b</a>`);
  });
  return new Promise((resolve) => server.listen(0, () => resolve(server)));
}

async function until(check, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = check();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('timed out');
}

test('an aborted runTests stops crawling and rejects with the reason', async (t) => {
  if (!(await browserAvailable())) return t.skip('no Chromium available');
  const server = await startEndlessSite();
  try {
    const abort = new AbortController();
    let pages = 0;
    const run = runTests({
      url: `http://127.0.0.1:${server.address().port}/`,
      mode: 'seo',
      crawlTabs: 2,
      signal: abort.signal,
      emit: (event) => {
        if (event === 'page' && ++pages === 3) abort.abort(new Error('Stopped — site paused'));
      },
    });
    await assert.rejects(run, /Stopped — site paused/);
    assert.ok(pages < 10, `kept crawling after the abort: ${pages} pages`);
  } finally {
    server.close();
  }
});

for (const [how, act, reason] of [
  ['pausing', (id) => db.updateSite(id, { enabled: false }) && runner.stopSite(id, 'Stopped — site paused'), /paused/],
  ['deleting', (id) => runner.stopSite(id, 'Stopped — site deleted') && db.deleteSite(id), null],
]) {
  test(`${how} a site stops its run and frees the queue`, async (t) => {
    if (!(await browserAvailable())) return t.skip('no Chromium available');
    const server = await startEndlessSite();
    try {
      const site = db.createSite({ url: `http://127.0.0.1:${server.address().port}/`, mode: 'seo', crawlTabs: 1 });
      assert.equal(runner.enqueueSite(site.id).ok, true);
      const running = await until(() => {
        const r = runner.state().running;
        return r && r.pagesDone >= 2 && r;
      });

      assert.equal(act(site.id), true);
      await until(() => runner.state().running === null);

      if (reason) {
        const run = db.getRun(running.runId);
        assert.equal(run.status, 'error');
        assert.match(run.error, reason);
      } else {
        assert.equal(db.getSite(site.id), null);
      }
    } finally {
      server.close();
    }
  });
}
