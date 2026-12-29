// One browser at a time.
//
// Runs are serialised because each drives a full Chromium and load times only
// compare across sites if a run has the machine to itself (see the top of
// lib/runner.js). A single-page recheck drives its own browser, so it has to
// obey the same rule from outside the queue — and that is what runExclusive is.
//
// The case worth pinning is the failure. A recheck that throws — a timeout, an
// unreachable host, a browser that would not launch — must still hand the lock
// back. A lock left held is not a visible bug: the button simply answers
// "another page is being rechecked" for the rest of the server's uptime, with
// nothing being rechecked at all, and a restart is the only cure.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { browserBusyReason, runExclusive } from '../lib/runner.js';

test('the browser is free when nothing is using it', () => {
  assert.equal(browserBusyReason(), null);
});

test('a second task is refused while the first holds the browser', async () => {
  let refused = null;
  await runExclusive(async () => {
    assert.ok(browserBusyReason(), 'the lock should read as held from inside');
    refused = await runExclusive(async () => 'should never run').catch((e) => e);
  });

  assert.ok(refused instanceof Error);
  assert.equal(refused.code, 'BROWSER_BUSY');
  assert.match(refused.message, /rechecked/i);
});

test('a task that throws still hands the browser back', async () => {
  const boom = await runExclusive(async () => {
    throw new Error('the page never loaded');
  }).catch((e) => e);

  assert.equal(boom.message, 'the page never loaded');
  assert.equal(browserBusyReason(), null, 'the lock outlived the failure that took it');
  // And the next one really can take it.
  assert.equal(await runExclusive(async () => 'ran'), 'ran');
});

test('the refusal explains itself, because it is shown to somebody', async () => {
  // These strings go straight into the table row — api.ts throws the server's
  // own error text and the Reaudit cell prints it. "BROWSER_BUSY" would be a
  // code leaking into a UI.
  const err = await runExclusive(() => runExclusive(async () => null)).catch((e) => e);
  assert.doesNotMatch(err.message, /BROWSER_BUSY/);
  assert.ok(err.message.endsWith('.'), 'it is a sentence');
});

test('a run waits for a recheck rather than being refused', () => {
  // The asymmetry is deliberate and easy to reverse by accident: refusing a run
  // because somebody pressed Reaudit turns a nightly scheduled run into one
  // that silently did not happen. processOne awaits the side task instead.
  const src = readFileSync(new URL('../lib/runner.js', import.meta.url), 'utf8');
  const processOne = src.slice(src.indexOf('async function processOne'), src.indexOf('async function notifyIfNeeded'));
  assert.match(processOne, /const inFlight = sideTask;/);
  assert.match(processOne, /await inFlight;/);
  // And it waits *after* claiming `current`, so no recheck can start during the
  // wait and hold the run up a second time.
  assert.ok(
    processOne.indexOf('current = {') === -1 || processOne.indexOf('await inFlight') > processOne.indexOf('try {'),
    'the wait belongs inside the try, after the run has been registered'
  );
});
