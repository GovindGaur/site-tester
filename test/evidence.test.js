// The evidence a failing test carries into the dashboard accordion. Every list
// here is capped because the whole set travels in the run's stored payload and
// over the live SSE stream — a test that records a thousand findings must not be
// able to make a run unopenable.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Trace, withoutShots, watchNetwork } from '../lib/evidence.js';

// The smallest thing watchNetwork will accept: somewhere to hang the listener,
// a current URL to judge same-origin against, and a way to feed it responses.
function fakePage(url) {
  const listeners = [];
  return {
    url: () => url,
    on: (_ev, fn) => listeners.push(fn),
    off: (_ev, fn) => listeners.splice(listeners.indexOf(fn), 1),
    listenerCount: () => listeners.length,
    respond: ({ method = 'POST', url: u, status = 200, type = 'fetch', contentType = 'application/json', body = '' }) => {
      for (const fn of listeners) {
        fn({
          url: () => u,
          status: () => status,
          headers: () => ({ 'content-type': contentType }),
          text: async () => body,
          request: () => ({ method: () => method, resourceType: () => type }),
        });
      }
    },
  };
}

test('a trace with nothing recorded produces no evidence at all', () => {
  const r = new Trace('Some test').pass('all good');
  assert.deepEqual(r, { name: 'Some test', status: 'pass', detail: 'all good' });
  assert.equal('evidence' in r, false, 'an empty accordion must not be offered');
});

test('steps keep their order and their outcome', () => {
  const t = new Trace('Newsletter subscription');
  t.ok('Opened the page').bad('Read the page back', 'no message').step('Waited', '', null);
  const { evidence } = t.fail('nope');
  assert.deepEqual(
    evidence.steps.map((s) => [s.n, s.ok]),
    [[1, true], [2, false], [3, null]]
  );
  assert.equal(evidence.steps[1].result, 'no message');
});

test('a custom test case reports itself as yours, with evidence attached', () => {
  const t = new Trace('Price is shown', { custom: true, testCaseId: 7 });
  t.bad('Searched the page', 'not found');
  const r = t.fail('missing');
  assert.equal(r.custom, true);
  assert.equal(r.testCaseId, 7);
  assert.ok(r.evidence.steps.length);
});

test('findings are capped, so one broken menu cannot bloat a run payload', () => {
  const t = new Trace('Main & mega-menu links');
  for (let i = 0; i < 500; i++) t.find({ label: 'Dead link', url: `https://x.test/${i}`, status: 404 });
  const { evidence } = t.fail('lots broken');
  assert.equal(evidence.findings.length, 200);
  assert.equal(evidence.findings[0].status, '404', 'a numeric status is normalised to text');
});

test('long prose and long markup are truncated rather than dropped', () => {
  const t = new Trace('Homepage loads');
  t.step('x'.repeat(400), 'y'.repeat(900), false);
  t.snippet('Big block', '<div>' + 'z'.repeat(5000) + '</div>');
  const { evidence } = t.fail('too long');
  assert.ok(evidence.steps[0].action.length <= 201, 'action clipped');
  assert.ok(evidence.steps[0].result.length <= 301, 'result clipped');
  assert.ok(evidence.html[0].code.length <= 1202, 'markup clipped');
  assert.ok(evidence.html[0].code.endsWith('…'), 'and marked as clipped');
});

test('snippets are capped and empty ones are ignored', () => {
  const t = new Trace('Product search');
  t.snippet('Nothing', '   \n  ');
  for (let i = 0; i < 20; i++) t.snippet(`Block ${i}`, `<p>${i}</p>`);
  const { evidence } = t.fail('x');
  assert.equal(evidence.html.length, 6);
  assert.equal(evidence.html[0].label, 'Block 0', 'the blank snippet was never stored');
});

test('steps collapse whitespace, since they are rendered as one line', () => {
  const t = new Trace('Cart page reachable');
  t.ok('Fetched\n  the   cart', 'HTTP\t200');
  const { evidence } = t.fail('x');
  assert.equal(evidence.steps[0].action, 'Fetched the cart');
  assert.equal(evidence.steps[0].result, 'HTTP 200');
});

test('withoutShots swaps the image for a flag and leaves everything else alone', () => {
  const shot = 'data:image/jpeg;base64,AAAA';
  const stripped = withoutShots([
    { name: 'A', status: 'fail', evidence: { url: 'https://x.test', shot, steps: [{ n: 1 }] } },
    { name: 'B', status: 'pass' },
    { name: 'C', status: 'fail', evidence: { fix: 'look here' } },
  ]);
  assert.equal(stripped[0].evidence.shot, undefined);
  assert.equal(stripped[0].evidence.hasShot, true);
  assert.equal(stripped[0].evidence.url, 'https://x.test');
  assert.deepEqual(stripped[0].evidence.steps, [{ n: 1 }]);
  assert.equal(stripped[1].evidence, undefined, 'a test with no evidence is untouched');
  assert.equal(stripped[2].evidence.hasShot, undefined, 'no flag when no shot was captured');
});

test('analytics beacons are left out of the network log', async () => {
  const page = fakePage('https://shop.test/');
  const net = watchNetwork(page);
  page.respond({ url: 'https://www.google-analytics.com/g/collect?v=2' });
  page.respond({ url: 'https://www.facebook.com/tr/', type: 'ping' });
  page.respond({ url: 'https://www.google.com/measurement/conversion?x=1' });
  page.respond({ url: 'https://cdn.test/style.css', method: 'GET', type: 'stylesheet' });
  page.respond({ url: 'https://shop.test/subscribe', status: 500, body: '{"error":"nope"}' });
  const log = await net.stop();
  assert.deepEqual(log.map((r) => r.url), ['https://shop.test/subscribe']);
  assert.equal(log[0].body, '{"error":"nope"}');
});

test("a reCAPTCHA call is kept — it explains why a submit was refused", async () => {
  const page = fakePage('https://shop.test/');
  const net = watchNetwork(page);
  page.respond({ url: 'https://www.google.com/recaptcha/api2/reload?k=x', type: 'xhr', body: 'rresp' });
  const log = await net.stop();
  assert.equal(log.length, 1);
});

test("third-party chatter cannot crowd out the site's own request", async () => {
  const page = fakePage('https://shop.test/');
  const net = watchNetwork(page);
  // 30 unrelated calls first, then the one that matters — the cap is 10, so a
  // first-come-first-served log would drop it entirely.
  for (let i = 0; i < 30; i++) page.respond({ url: `https://widget${i}.test/x` });
  page.respond({ url: 'https://shop.test/subscribe', status: 500 });
  const log = await net.stop();
  assert.equal(log.length, 10);
  assert.equal(log[0].url, 'https://shop.test/subscribe', 'the site\'s own failing call ranks first');
});

test('watchNetwork detaches its listener when stopped', async () => {
  const page = fakePage('https://shop.test/');
  const net = watchNetwork(page);
  assert.equal(page.listenerCount(), 1);
  await net.stop();
  assert.equal(page.listenerCount(), 0);
});

test('withoutShots does not mutate the payload it was given', () => {
  const evidence = { shot: 'data:image/jpeg;base64,AAAA' };
  const original = [{ name: 'A', evidence }];
  withoutShots(original);
  assert.equal(original[0].evidence.shot, 'data:image/jpeg;base64,AAAA');
});
