// Whether Figma accepts a token, asked when the token is entered.
//
// The distinction this file exists to protect: "Figma said no" and "we could not
// ask Figma" are different answers. The first is a verdict the user must act on
// — make a new token. The second is our problem, and reporting it as the first
// sends someone off to regenerate a token that was fine all along.
//
// So a rejection returns, and only an unanswerable request throws. Every test
// below is really that one rule seen from a different angle.
import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyFigmaToken } from '../lib/visualdiff.js';

// Stand in for the network. Returns the calls made, so a test can assert on how
// the request was shaped as well as what came back.
function withFetch(impl, run) {
  const real = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, opts) => {
    calls.push({ url: String(url), opts });
    return impl(String(url), opts);
  };
  try {
    return run(calls);
  } finally {
    globalThis.fetch = real;
  }
}

const reply = (status, body = {}) => ({
  status,
  ok: status >= 200 && status < 300,
  json: async () => body,
});

test('an empty token is answered without troubling Figma', async () => {
  await withFetch(
    () => {
      throw new Error('should not have been called');
    },
    async (calls) => {
      const r = await verifyFigmaToken('');
      assert.equal(r.valid, false);
      assert.match(r.reason, /no token/i);
      assert.equal(calls.length, 0);
    }
  );
});

test('a rejection is a result, not a failure', async () => {
  // The whole point. If these threw, the caller could not tell them apart from
  // Figma being unreachable, and would have to guess which message to show.
  for (const status of [401, 403]) {
    await withFetch(
      () => reply(status),
      async () => {
        const r = await verifyFigmaToken('figd_bad');
        assert.equal(r.valid, false, `${status} should be a verdict`);
        assert.match(r.reason, /expired, revoked, or copied incompletely/);
      }
    );
  }
});

test('an accepted token comes back with the account it belongs to', async () => {
  await withFetch(
    () => reply(200, { handle: 'Govind', email: 'someone@example.com' }),
    async () => {
      const r = await verifyFigmaToken('figd_good');
      assert.equal(r.valid, true);
      assert.equal(r.handle, 'Govind');
      // The handle identifies the account; the address is not read back to
      // whoever pasted the token.
      assert.equal('email' in r, false);
    }
  );
});

test('an accepted token with no handle is still accepted', async () => {
  await withFetch(
    () => reply(200, {}),
    async () => {
      const r = await verifyFigmaToken('figd_good');
      assert.deepEqual(r, { valid: true, handle: '' });
    }
  );
});

test('being unable to ask is never reported as a bad token', async () => {
  // A 500 from Figma, a dead network and a timeout all mean the same thing: no
  // answer. None of them may resolve to `valid: false`.
  await withFetch(
    () => reply(500),
    async () => assert.rejects(() => verifyFigmaToken('figd_x'), /returned 500/)
  );

  await withFetch(
    () => {
      throw new Error('getaddrinfo ENOTFOUND api.figma.com');
    },
    async () => assert.rejects(() => verifyFigmaToken('figd_x'), /ENOTFOUND/)
  );

  await withFetch(
    () => {
      const e = new Error('The operation was aborted');
      e.name = 'TimeoutError';
      throw e;
    },
    async () => assert.rejects(() => verifyFigmaToken('figd_x'), /did not respond in time/)
  );
});

test('the token travels in a header, never in the URL', async () => {
  // A token in a query string ends up in access logs, proxy logs and browser
  // history. Figma's API takes it as a header; this pins that it stays there.
  await withFetch(
    () => reply(200, { handle: 'x' }),
    async (calls) => {
      await verifyFigmaToken('figd_secret_value');
      assert.equal(calls.length, 1);
      assert.equal(calls[0].url.includes('figd_secret_value'), false, 'token leaked into the URL');
      assert.equal(calls[0].opts.headers['X-Figma-Token'], 'figd_secret_value');
      assert.match(calls[0].url, /api\.figma\.com\/v1\/me$/);
    }
  );
});
