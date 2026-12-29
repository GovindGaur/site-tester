// The quiet re-check after a crowded crawl — see recheckCrowdedPages in
// lib/tester.js.
//
// Several tabs share one connection, so a crowded crawl reads pages slower than
// they are and can see a busy server fail. Before any of that reaches a report
// the page is loaded again alone. These tests drive a real browser at a local
// site whose pages misbehave on a schedule — slow on the first request only,
// failing twice and then fine — so what the re-check must conclude is known in
// advance, not inferred from timing.
//
// The 1-tab run is the control: it is the crawl as it always was, and it must
// still report everything the re-check would have cleared.

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { chromium } from 'playwright';
import { runTests } from '../lib/tester.js';
import { atomicIssues } from '../lib/issues.js';
import { SLOW_PAGE_MS } from '../lib/thresholds.js';

const SLOW = SLOW_PAGE_MS + 600;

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

const html = (title, body) =>
  `<!doctype html><html><head><title>${title}</title></head><body><h1>${title}</h1>${body}</body></html>`;
const links = (...paths) => paths.map((p) => `<a href="${p}">${p}</a>`).join(' ');

// Each path answers according to how many times it has been asked — the crawl's
// visit is #1, visitPage's retry #2, the re-check whichever comes next.
function startSite() {
  const hits = new Map();
  let port;
  const server = http.createServer((req, res) => {
    const path = req.url.split('?')[0];
    const n = (hits.get(path) || 0) + 1;
    hits.set(path, n);
    const send = (ms, status, body) =>
      setTimeout(() => res.writeHead(status, { 'content-type': 'text/html' }).end(body), ms);

    if (req.headers.host.startsWith('localhost')) return send(0, 404, 'gone'); // the "external" site
    switch (path) {
      case '/':
        // Slow the first time only. Measured alone (nothing else is queued
        // yet), so it is genuinely slow and must stay reported.
        return send(n === 1 ? SLOW : 50, 200,
          html('Home', links('/a', '/b', '/c', '/slow-crowded', '/really-slow', '/becomes-slow', '/flaky', '/missing')));
      case '/a': return send(50, 200, html('A', links('/d', '/e')));
      case '/b': return send(50, 200, html('B', links('/f')));
      case '/c': return send(50, 200, html('C', links('/g')));
      case '/d': case '/e': case '/f': case '/g': return send(50, 200, html(path, ''));
      // Slow on the crowded visit, fast alone: the finding must not survive.
      case '/slow-crowded': return send(n === 1 ? SLOW : 50, 200, html('Slow crowded', ''));
      // Slow every time: the finding must survive, with its screenshot.
      case '/really-slow': return send(SLOW, 200, html('Really slow', ''));
      // Under the load line crowded but with a slow first byte, so it is sent
      // back — and alone it is slow. Reported slow, and needs a screenshot it
      // never had.
      case '/becomes-slow': return send(n === 1 ? 1300 : SLOW, 200, html('Becomes slow', ''));
      // A busy server: 503 on the crawl's visit and on its retry, fine after.
      // Loaded alone it has a broken image and an outbound link, so the
      // recovered page must bring findings the crawl never saw.
      case '/flaky':
        if (n <= 2) return send(50, 503, html('Busy', ''));
        return send(50, 200, html('Flaky', `<img src="/no-such.png"> <a href="http://localhost:${port}/from-flaky">out</a>`));
      default:
        return send(0, 404, html('Not found', ''));
    }
  });
  return new Promise((resolve) =>
    server.listen(0, () => {
      port = server.address().port;
      resolve({ server, port, hits });
    })
  );
}

async function crawl(crawlTabs) {
  const site = await startSite();
  const logs = [];
  try {
    const results = await runTests({
      url: `http://127.0.0.1:${site.port}/`,
      mode: 'seo', // crawls, without the shop suite
      maxPages: 50,
      checkExternal: true,
      crawlTabs,
      emit: (type, d) => type === 'log' && logs.push(String(d.msg)),
    });
    const at = (path) => results.pages.find((p) => new URL(p.url).pathname === path);
    const keys = new Set(atomicIssues(results).map((a) => a.key.replace(/:\d+\//, ':PORT/')));
    const has = (prefix, path) => keys.has(`${prefix}|http://127.0.0.1:PORT${path}`);
    return { results, at, keys, has, logs, hits: site.hits };
  } finally {
    site.server.close();
  }
}

test('four tabs: the re-check keeps real findings and drops crowded ones', { timeout: 120000 }, async (t) => {
  if (!(await browserAvailable())) return t.skip('Chromium is not installed');
  const run = await crawl(4);
  const { at, has, keys, logs, hits } = run;

  // The homepage was measured alone and is really slow: never re-checked.
  assert.ok(at('/').loadMs > SLOW_PAGE_MS, 'homepage stays slow');
  assert.equal(at('/').crowdedTiming, undefined, 'homepage is not re-checked');
  assert.ok(has('slow', '/'), 'slow homepage is reported');

  // Slow only while crowded: re-measured alone, finding and screenshot gone.
  const sc = at('/slow-crowded');
  assert.ok(sc.crowdedTiming.loadMs > SLOW_PAGE_MS, 'it did read slow while crowded');
  assert.ok(sc.loadMs <= SLOW_PAGE_MS, 'alone it is fast');
  assert.ok(!has('slow', '/slow-crowded'), 'no slow finding');
  assert.equal(sc.screenshot, null, 'its "slow" screenshot was handed back');

  // Slow every time: still reported, still has its evidence.
  const rs = at('/really-slow');
  assert.ok(has('slow', '/really-slow'));
  assert.ok(rs.crowdedTiming, 'it was re-checked');
  assert.match(rs.screenshot || '', /^data:image\/jpeg/);

  // Fast crowded, slow alone: reported, and given the screenshot it lacked.
  const bs = at('/becomes-slow');
  assert.ok(bs.crowdedTiming.loadMs <= SLOW_PAGE_MS);
  assert.ok(has('slow', '/becomes-slow'));
  assert.match(bs.screenshot || '', /^data:image\/jpeg/, 'newly slow page has a screenshot');

  // Failed twice crowded, loads alone: not a load failure. Its own findings —
  // the broken image, the dead outbound link — come from the alone visit.
  const fl = at('/flaky');
  assert.equal(fl.ok, true);
  assert.equal(fl.status, 200);
  assert.equal(fl.crowdedFailure.status, 503);
  assert.ok(!has('load', '/flaky'), 'no "Page failed to load"');
  assert.equal(fl.brokenImages.length, 1, 'broken image found on the recovered page');
  assert.match(fl.screenshot || '', /^data:image\/jpeg/, 'recovered page with an issue has a screenshot');
  assert.ok([...keys].some((k) => k === 'ext|http://localhost:PORT/from-flaky'), 'its outbound link was checked');

  // A 404 is a real answer: still reported, and never asked a second time.
  assert.ok(has('load', '/missing'));
  assert.equal(hits.get('/missing'), 1);

  // The log says what each re-check concluded.
  assert.ok(logs.some((l) => /re-check \d+ms → \d+ms .*\/slow-crowded/.test(l)));
  assert.ok(logs.some((l) => /re-check \[503\] → \[200\].*\/flaky.*loads fine alone/.test(l)));
});

test('one tab: no re-check — the crawl reports exactly what it always did', { timeout: 120000 }, async (t) => {
  if (!(await browserAvailable())) return t.skip('Chromium is not installed');
  const { at, has, logs } = await crawl(1);

  assert.ok(!logs.some((l) => /Re-checking/.test(l)), 'no re-check ran');
  for (const p of run1Pages(at)) assert.equal(p.crowdedTiming, undefined);
  // One tab measures every page alone, so its first reading is the reading.
  assert.ok(has('slow', '/slow-crowded'));
  assert.ok(has('slow', '/really-slow'));
  assert.ok(has('load', '/flaky'), 'failed twice, reported as failed');
});

function run1Pages(at) {
  return ['/', '/slow-crowded', '/really-slow', '/becomes-slow'].map(at).filter(Boolean);
}
