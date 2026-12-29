// Which console errors count as a site defect. The crawler runs every page in a
// fresh, cookie-less browser context, and that state makes the browser log its
// own privacy decisions at error level. Screening those out is what keeps the
// JS errors column meaningful — but screen one message too many and a real
// fault disappears from the report, so both directions are pinned here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { isBrowserPolicyNoise } from '../lib/tester.js';

test('the browser refusing an embed its own cookies is not a site defect', () => {
  // Seen on every page of a real crawl: reCAPTCHA's iframe asking for storage
  // access, being refused because the profile has no Google cookies to grant,
  // and carrying on working regardless.
  assert.ok(isBrowserPolicyNoise('requestStorageAccess: Permission denied.'));
  assert.ok(isBrowserPolicyNoise('requestStorageAccess: Permission denied'));
});

test('third-party cookie policy notices are screened too', () => {
  assert.ok(
    isBrowserPolicyNoise(
      'A third-party cookie will be blocked in future Chrome versions as Chrome' +
        ' is moving towards a new experience.'
    )
  );
  assert.ok(
    isBrowserPolicyNoise(
      'Blocked the setting of a cookie because it came from a cross-site response.'
    )
  );
});

test('a real JavaScript fault is never screened', () => {
  // The report exists for these. Every one must survive the filter.
  const real = [
    'Minified React error #418; visit https://react.dev/errors/418?args[]=HTML&args[]=' +
      ' for the full message or use the non-minified dev environment for full errors.',
    "Uncaught TypeError: Cannot read properties of null (reading 'addEventListener')",
    'Uncaught ReferenceError: jQuery is not defined',
    'Failed to load resource: the server responded with a status of 404 (Not Found)',
    'Uncaught (in promise) TypeError: Failed to fetch',
    'Swiper Loop Warning: The number of slides is not enough for loop mode',
    'Access to fetch has been blocked by CORS policy',
  ];
  for (const msg of real) {
    assert.equal(isBrowserPolicyNoise(msg), false, msg.slice(0, 60));
  }
});

test('the filter does not fall over on odd input', () => {
  for (const odd of [null, undefined, '', 0, {}]) {
    assert.equal(isBrowserPolicyNoise(odd), false);
  }
});

test('storage access is matched on the message, not on who logged it', () => {
  // The same refusal reaches us from different embeds with different wording
  // around it; the filter keys on the API name so a new embed needs no change.
  assert.ok(isBrowserPolicyNoise('Uncaught (in promise) requestStorageAccess: Permission denied.'));
  assert.ok(isBrowserPolicyNoise('document.requestStorageAccess() was denied'));
});
