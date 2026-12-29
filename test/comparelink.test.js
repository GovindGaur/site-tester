// The key the Compare pane's live frame is served against.
//
// It is a credential — whoever holds one can have this server fetch that origin
// on their behalf — so what is tested here is mostly what it refuses and when it
// forgets. `now` is passed in rather than read from the clock, so expiry is a
// test rather than a wait.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createLinkStore, LINK_TTL_MS, MAX_LINKS } from '../lib/comparelink.js';

const URL_A = 'https://shop.example.com/home-viewing-service';
const URL_B = 'https://other.example.com/';

test('a key resolves to the page it was minted for', () => {
  const store = createLinkStore();
  const key = store.remember(URL_A);
  assert.equal(store.lookup(key), URL_A);
});

test('two pages get two keys, and neither opens the other', () => {
  const store = createLinkStore();
  const a = store.remember(URL_A);
  const b = store.remember(URL_B);
  assert.notEqual(a, b);
  assert.equal(store.lookup(a), URL_A);
  assert.equal(store.lookup(b), URL_B);
});

test('a key nobody minted is refused', () => {
  const store = createLinkStore();
  store.remember(URL_A);
  assert.equal(store.lookup('nosuchkeynosuchkeynosuch'), null);
  assert.equal(store.lookup(''), null);
  assert.equal(store.lookup(undefined), null);
});

test('a key stops working once it has aged out', () => {
  const store = createLinkStore();
  const t0 = 1_000_000;
  const key = store.remember(URL_A, t0);

  assert.equal(store.lookup(key, t0 + LINK_TTL_MS - 1), URL_A, 'good right up to the edge');
  assert.equal(store.lookup(key, t0 + LINK_TTL_MS), null, 'and not on it');
  // Expired is *gone*, not merely refused — an expired key left in the map is a
  // credential the process is still holding.
  assert.equal(store.size, 0);
});

test('an expired key and an invented one are refused identically', () => {
  // Telling the two apart would tell a stranger which keys were once real.
  const store = createLinkStore();
  const t0 = 1_000_000;
  const key = store.remember(URL_A, t0);
  assert.equal(store.lookup(key, t0 + LINK_TTL_MS), store.lookup('invented', t0 + LINK_TTL_MS));
});

test('minting sweeps whatever has expired, so an idle tab does not pile keys up', () => {
  const store = createLinkStore({ ttlMs: 1000 });
  store.remember(URL_A, 0);
  store.remember(URL_A, 0);
  assert.equal(store.size, 2);
  store.remember(URL_B, 5000);
  assert.equal(store.size, 1, 'both stale ones went, only the new one is held');
});

test('the store is capped, and the oldest key is the one that goes', () => {
  // Minting is something a browser does rather than a person: every Compare
  // click makes one. Without a ceiling a long session is an unbounded map.
  const store = createLinkStore({ max: 3 });
  const first = store.remember('https://a.example.com/');
  const second = store.remember('https://b.example.com/');
  store.remember('https://c.example.com/');
  store.remember('https://d.example.com/');

  assert.equal(store.size, 3);
  assert.equal(store.lookup(first), null, 'the oldest was dropped to make room');
  assert.equal(store.lookup(second), 'https://b.example.com/', 'the rest are untouched');
});

test('the defaults are the ones the routes were written against', () => {
  assert.equal(LINK_TTL_MS, 30 * 60 * 1000);
  assert.equal(MAX_LINKS, 200);
});

test('a key is long enough to be a credential', () => {
  // It is the entire authorisation for the proxy route, so it is the same 24
  // characters from a 36-letter alphabet a review proxy host uses — about 124
  // bits.
  const store = createLinkStore();
  const key = store.remember(URL_A);
  assert.match(key, /^[a-z0-9]{24}$/);
});
