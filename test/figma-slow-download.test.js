// Reading from Figma on a slow connection.
//
// A Design Match run failed with "The operation was aborted due to timeout" —
// Node's wording, printed as-is into the Word document — because Figma's
// rendered PNG (3.3MB for one long page) was fetched under a flat 60-second
// limit on the whole transfer. The connection was slow, not dead: reproduced
// against a local server sending 40kB/s, the old code gave up at 60s and the new
// code finished at 86s.
//
// fetchFigmaBody times stalls instead. These tests run it against a local
// server with the limits scaled down to milliseconds.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import { fetchFigmaBody } from '../lib/figma.js';
import { fetchFigmaPrototypeDevice } from '../lib/sections.js';

/** A local server whose handler decides how (and whether) to send. */
async function serve(handler) {
  let hits = 0;
  const server = http.createServer((req, res) => {
    hits += 1;
    handler(req, res, hits);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}/x`;
  return {
    url,
    hits: () => hits,
    close: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }),
  };
}

/** Send `total` bytes, `chunk` at a time, one chunk every `everyMs`. */
const dribble = (total, chunk, everyMs) => (req, res) => {
  res.writeHead(200, { 'content-length': String(total) });
  let sent = 0;
  const tick = setInterval(() => {
    const n = Math.min(chunk, total - sent);
    res.write(Buffer.alloc(n, 7));
    sent += n;
    if (sent >= total) {
      clearInterval(tick);
      res.end();
    }
  }, everyMs);
  req.on('close', () => clearInterval(tick));
};

test('a slow transfer that keeps moving finishes, however long it takes', async () => {
  // 20 chunks, 40ms apart: 800ms in all, four times the stall limit — which a
  // flat limit of that size would have cut off a quarter of the way through.
  const s = await serve(dribble(20 * 1000, 1000, 40));
  try {
    const { res, body } = await fetchFigmaBody(s.url, { stallMs: 200, maxMs: 5000 });
    assert.equal(res.status, 200);
    assert.equal(body.length, 20 * 1000);
  } finally {
    await s.close();
  }
});

test('a transfer that stops is abandoned, retried, and reported in words', async () => {
  // Headers and a first chunk, then nothing.
  const s = await serve((req, res) => {
    res.writeHead(200, { 'content-length': '100000' });
    res.write(Buffer.alloc(10));
  });
  try {
    await assert.rejects(
      fetchFigmaBody(s.url, { what: 'Downloading the rendered design from Figma', stallMs: 150, maxMs: 5000, retries: 1 }),
      (err) => {
        assert.equal(err.stalled, true);
        assert.match(err.message, /^Downloading the rendered design from Figma stopped/);
        assert.match(err.message, /Run it again on a stable connection/);
        // Not Node's own wording, which is what reached the report before.
        assert.doesNotMatch(err.message, /operation was aborted/);
        return true;
      }
    );
    assert.equal(s.hits(), 2, 'tried once more before giving up');
  } finally {
    await s.close();
  }
});

test('a transfer too slow to finish at all is stopped by the overall cap, without a retry', async () => {
  // Always moving, never done: one byte every 20ms against a 300ms cap.
  const s = await serve(dribble(1e6, 1, 20));
  try {
    await assert.rejects(fetchFigmaBody(s.url, { stallMs: 200, maxMs: 300, retries: 3 }), (err) => {
      assert.equal(err.stalled, false);
      assert.equal(err.timedOut, true);
      assert.match(err.message, /connection is too slow/);
      return true;
    });
    // A second attempt would take exactly as long again.
    assert.equal(s.hits(), 1);
  } finally {
    await s.close();
  }
});

test('an error status comes back with its body, for the caller to report', async () => {
  const s = await serve((req, res) => {
    res.writeHead(403, { 'content-type': 'application/json' });
    res.end('{"err":"Invalid token"}');
  });
  try {
    const { res, body } = await fetchFigmaBody(s.url, { stallMs: 500 });
    assert.equal(res.status, 403);
    assert.equal(JSON.parse(body.toString()).err, 'Invalid token');
  } finally {
    await s.close();
  }
});

test('a failure that is not a timeout is passed through untouched', async () => {
  // Nothing listens on port 9 on a normal machine; a refused connection must
  // keep its own error rather than be dressed up as a stall.
  await assert.rejects(fetchFigmaBody('http://127.0.0.1:9/', { stallMs: 5000 }), (err) => {
    assert.ok(!err.timedOut);
    return true;
  });
});

test('the prototype device answers null when Figma cannot be reached, as it promises', async () => {
  // It used to let a timeout escape as a thrown error.
  const real = globalThis.fetch;
  globalThis.fetch = () => Promise.reject(Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }));
  try {
    assert.equal(await fetchFigmaPrototypeDevice({ fileKey: 'F', nodeId: '1:2', token: 't' }), null);
  } finally {
    globalThis.fetch = real;
  }
});
