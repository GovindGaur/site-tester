// The API never hangs up before the proxy in front of it does.
//
// Nothing reaches this server directly. Next proxies every /api call to it over
// a pooled keep-alive connection, and Node retires an idle keep-alive socket
// after five seconds — sooner than the client in front of it does. A server that
// hangs up first hands that client sockets it believes are still open, which is
// why the standing advice for Node behind a proxy is to make this side wait
// longer.
//
// These are two numbers in a file whose relationship is easy to break with a
// one-word edit that nothing else would catch, so it is pinned here.
//
// Not a regression test for any particular incident: a scaled-down reproduction
// of the race failed to reproduce it, because Node's agent notices a closed
// socket and opens a fresh one. This is hardening, and the tests below say only
// what the numbers must satisfy.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
const setting = (name) => {
  const m = new RegExp(`server\\.${name}\\s*=\\s*([\\d_]+)`).exec(src);
  assert.ok(m, `server.js no longer sets ${name}`);
  return Number(m[1].replace(/_/g, ''));
};

// Node's own default, and the whole reason this file exists.
const NODE_DEFAULT_KEEPALIVE_MS = 5000;

test('the server holds a connection longer than Node would by default', () => {
  assert.ok(
    setting('keepAliveTimeout') > NODE_DEFAULT_KEEPALIVE_MS,
    'keepAliveTimeout must beat the 5s default, or the proxy keeps finding closed sockets'
  );
});

test('headersTimeout outlasts keepAliveTimeout', () => {
  // Node applies the shorter of the two to a connection it has just agreed to
  // hold open, so a headersTimeout below keepAliveTimeout silently undoes it.
  assert.ok(
    setting('headersTimeout') > setting('keepAliveTimeout'),
    'headersTimeout must exceed keepAliveTimeout or the longer keep-alive is ignored'
  );
});

test('a comparison that takes a minute still fits inside the window', () => {
  // Measured: a 1920x12524 frame against the built page took 52 seconds end to
  // end. The keep-alive window has to cover a request like that with room over,
  // not sit just above it.
  assert.ok(
    setting('keepAliveTimeout') >= 75_000,
    'a slow compare must finish well inside the keep-alive window'
  );
});

test('Node still defaults to the five seconds this works around', () => {
  // If a future Node raises its own default past ours, the reasoning above stops
  // applying and these numbers should be revisited rather than quietly kept.
  const s = http.createServer();
  try {
    assert.equal(
      s.keepAliveTimeout,
      NODE_DEFAULT_KEEPALIVE_MS,
      `Node's default keep-alive is now ${s.keepAliveTimeout}ms — re-check server.js`
    );
  } finally {
    s.close();
  }
});
