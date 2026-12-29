// What counts as a payment provider on a checkout page. The payment test is
// informational — it never puts a transaction through the shop — so the whole
// value of the row is the accuracy of this matching. A provider missed reads as
// "no gateway on this checkout", and a provider invented from a footer badge
// reads as a gateway that isn't there; both are pinned here.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  matchPaymentProviders,
  isGatewayDown,
  matchGatewayMode,
  isNonProductionHost,
  PAYMENT_PROVIDERS,
  GATEWAY_TEST_SIGNALS,
  GATEWAY_LIVE_SIGNALS,
} from '../lib/tester.js';

const names = (list) => list.map((p) => p.name);

test('a provider whose own code ran on the page is reported as loaded', () => {
  const out = matchPaymentProviders({
    hosts: ['www.theshop.co.uk', 'js.stripe.com', 'm.stripe.network', 'cdn.jsdelivr.net'],
  });
  assert.deepEqual(names(out.loaded), ['Stripe']);
  assert.equal(out.loaded[0].host, 'js.stripe.com'); // the first host that matched, for the evidence trail
  assert.deepEqual(out.named, []);
});

test('a redirect gateway offered by name only is still reported', () => {
  // The normal state of PayPal or Klarna before the shopper commits: a radio
  // button, with nothing loaded from the provider at all.
  const out = matchPaymentProviders({
    hosts: ['www.theshop.co.uk'],
    text: 'Pay by card | PayPal | Klarna - Pay in 3 interest-free instalments',
  });
  assert.deepEqual(out.loaded, []);
  assert.deepEqual(out.named.sort(), ['Klarna', 'PayPal']);
});

test('a provider is not reported twice when it both loaded and is named', () => {
  const out = matchPaymentProviders({
    hosts: ['js.stripe.com'],
    text: 'Card payments powered by Stripe',
  });
  assert.deepEqual(names(out.loaded), ['Stripe']);
  assert.deepEqual(out.named, [], 'a loaded provider must not also appear as offered-by-name');
});

test('a lookalike domain is not a payment provider', () => {
  // The host patterns are anchored for this reason: a shop loading a script
  // from stripe.com.cdn.example or notpaypal.com is not evidence of a gateway,
  // and reporting one would send somebody looking for a gateway that isn't there.
  const out = matchPaymentProviders({
    hosts: [
      'stripe.com.cdn.example.net',
      'notpaypal.com',
      'mystripe.com',
      'paypal.com.phishing.test',
      'klarna.example.com',
    ],
  });
  assert.deepEqual(out.loaded, []);
});

test('a subdomain of a provider still counts', () => {
  const out = matchPaymentProviders({
    hosts: ['checkout.klarna.com', 'www.paypalobjects.com', 'checkoutshopper-live.adyen.com'],
  });
  assert.deepEqual(names(out.loaded).sort(), ['Adyen', 'Klarna', 'PayPal']);
});

test('Apple Pay is matched on its label, having no host of its own', () => {
  // It is a browser API plus a server-side handshake, so there is no script to
  // watch for. If the table ever grows a host for it, this test is why not.
  const apple = PAYMENT_PROVIDERS.find((p) => p.name === 'Apple Pay');
  assert.equal(apple.host, null);
  const out = matchPaymentProviders({ hosts: [], text: 'Buy with Apple Pay' });
  assert.deepEqual(out.named, ['Apple Pay']);
});

test('offline methods are named rather than counted as a gateway', () => {
  // A shop that takes only bank transfer has no gateway to be broken. Saying
  // "no payment provider found" and stopping there would read as a fault.
  const out = matchPaymentProviders({
    hosts: [],
    text: 'Direct bank transfer — make your payment directly into our bank account. Cheque payment. Cash on delivery.',
  });
  assert.deepEqual(out.loaded, []);
  assert.deepEqual(out.named, []);
  assert.deepEqual(out.offline.sort(), ['Bank transfer', 'Cash on delivery', 'Cheque']);
});

test('card-network badges are not mistaken for a gateway', () => {
  // Visa/Mastercard/Amex are what the card is, not who processes it. Every shop
  // has these in the footer.
  const out = matchPaymentProviders({
    hosts: [],
    text: 'We accept Visa, Mastercard, Maestro and American Express',
  });
  assert.deepEqual(out.loaded, []);
  assert.deepEqual(out.named, []);
  assert.deepEqual(out.offline, []);
});

test('the matcher does not fall over on odd input', () => {
  // It runs on whatever a live checkout hands back, including nothing at all.
  for (const odd of [undefined, {}, { hosts: null, text: null }, { hosts: [null, '', 0, {}] }]) {
    const out = matchPaymentProviders(odd);
    assert.deepEqual(out.loaded, []);
    assert.deepEqual(out.named, []);
    assert.deepEqual(out.offline, []);
  }
});

test('a gateway the shop cannot reach at all is down', () => {
  // The only failures worth failing a run over: the request never got to the
  // provider, so a shopper at the payment step gets no card form either.
  for (const error of [
    'net::ERR_NAME_NOT_RESOLVED',
    'net::ERR_CONNECTION_REFUSED',
    'net::ERR_CONNECTION_TIMED_OUT',
    'net::ERR_ADDRESS_UNREACHABLE',
    'net::ERR_SSL_PROTOCOL_ERROR',
    'net::ERR_CERT_DATE_INVALID',
    'net::ERR_EMPTY_RESPONSE',
  ]) {
    assert.ok(isGatewayDown({ status: 'failed', error }), error);
  }
  assert.ok(isGatewayDown({ status: 503 }), 'a 5xx from the provider is the provider being down');
  assert.ok(isGatewayDown({ status: 500 }));
});

test('a response the browser declined is not the gateway being down', () => {
  // The bug this pins: a live gateway returning 404 to a <script> request comes
  // back as ERR_BLOCKED_BY_ORB, not as a status, and an iframe the page tears
  // down comes back as ERR_ABORTED. Failing a run on either would cry wolf on
  // a working shop — this test submits nothing, so being turned away is normal.
  for (const error of [
    'net::ERR_BLOCKED_BY_ORB',
    'net::ERR_ABORTED',
    'net::ERR_BLOCKED_BY_CLIENT',
    'net::ERR_BLOCKED_BY_RESPONSE',
    'net::ERR_FAILED',
  ]) {
    assert.equal(isGatewayDown({ status: 'failed', error }), false, error);
  }
});

test('an ordinary or refused response is not the gateway being down', () => {
  assert.equal(isGatewayDown({ status: 200 }), false);
  assert.equal(isGatewayDown({ status: 302 }), false);
  assert.equal(isGatewayDown({ status: 404 }), false, 'a 404 can be an idle probe being turned away');
  assert.equal(isGatewayDown({ status: 403 }), false);
  assert.equal(isGatewayDown({}), false, 'nothing recorded is not evidence of a fault');
  assert.equal(isGatewayDown(), false);
  assert.equal(isGatewayDown({ status: 'failed' }), false, 'a failure with no reason given is not proof');
});

/* ---------------- test vs live credentials ---------------- */

test('a test publishable key is spotted in inline checkout config', () => {
  // The defect this exists for: a shop left on test keys looks completely
  // healthy — card form loads, page behaves — and takes no money at all.
  const out = matchGatewayMode(`
    <script>var stripe = Stripe("pk_test_51H8xY2eZvKYlo2CkqPmZ3nQd");</script>
  `);
  assert.deepEqual(out.test, ['Stripe test key']);
  assert.deepEqual(out.live, []);
});

test('a live publishable key is reported as live, not as test', () => {
  const out = matchGatewayMode('Stripe("pk_live_51H8xY2eZvKYlo2CkqPmZ3nQd")');
  assert.deepEqual(out.test, []);
  assert.deepEqual(out.live, ['Stripe live key']);
});

test('sandbox hosts are test credentials whatever the key looks like', () => {
  const cases = [
    ['https://www.sandbox.paypal.com/sdk/js?client-id=AXy', 'PayPal sandbox'],
    ['https://www.paypal.com/sdk/js?client-id=sb&currency=GBP', 'PayPal sandbox'],
    ['https://checkoutshopper-test.adyen.com/checkoutshopper/sdk/5.x/adyen.js', 'Adyen test'],
    ['https://try.access.worldpay.com/verifiedTokens', 'Worldpay test'],
    ['https://pi-test.sagepay.com/api/v1/', 'Opayo / Sage Pay test'],
    ['https://x.playground.klarna.com/lib.js', 'Klarna playground'],
    ['https://apitest.authorize.net/xml/v1/request.api', 'Authorize.net test'],
    ['https://sandbox.web.squarecdn.com/v1/square.js', 'Square sandbox'],
    ['Razorpay({key: "rzp_test_1DP5mmOlF5G5ag"})', 'Razorpay test key'],
  ];
  for (const [config, expected] of cases) {
    assert.deepEqual(matchGatewayMode(config).test, [expected], config);
  }
});

test('live gateway hosts are not read as test credentials', () => {
  // The mirror of the case above: these are the URLs a working live shop has,
  // and calling any of them "test mode" would fail a healthy checkout.
  for (const config of [
    'https://js.stripe.com/v3',
    'https://www.paypal.com/sdk/js?client-id=AZDxjDScFpQtjWTOUtWKbyN_bDt4OgqaF4eYXlewfBP4-8aqX3PiV8e1GWU6liB2CUXlkA59kJXE7M6R',
    'https://checkoutshopper-live.adyen.com/checkoutshopper/sdk/5.x/adyen.js',
    'https://pi-live.sagepay.com/api/v1/',
    'https://x.klarna.com/lib.js',
    'https://api.authorize.net/xml/v1/request.api',
    'https://web.squarecdn.com/v1/square.js',
  ]) {
    assert.deepEqual(matchGatewayMode(config).test, [], config);
  }
});

test('a checkout with no keys in its markup claims neither mode', () => {
  // Normal for a gateway that keeps everything server-side, and must not be
  // reported as either — an absent signal is not a live signal.
  const out = matchGatewayMode('<form action="/order/confirm"><input name="cardnumber"></form>');
  assert.deepEqual(out.test, []);
  assert.deepEqual(out.live, []);
  for (const odd of [undefined, null, '', 0]) {
    assert.deepEqual(matchGatewayMode(odd), { test: [], live: [] });
  }
});

test('the credential patterns are all valid and survive the trip into the page', () => {
  // The test rebuilds each pattern inside the browser from source + flags, so a
  // pattern that only works as a literal here would silently match nothing.
  for (const s of [...GATEWAY_TEST_SIGNALS, ...GATEWAY_LIVE_SIGNALS]) {
    assert.ok(s.name, 'a credential signal has no name');
    assert.doesNotThrow(() => new RegExp(s.re.source, s.re.flags), `${s.name} does not rebuild`);
  }
});

test('a host that names itself non-production is expected to be on test keys', () => {
  for (const host of [
    'staging.theshop.co.uk',
    'shop-staging.theshop.co.uk',
    'dev.theshop.co.uk',
    'test.theshop.com',
    'uat.theshop.com',
    'demo.theshop.com',
    'theshop.local',
    'localhost',
    '127.0.0.1',
  ]) {
    assert.ok(isNonProductionHost(host), host);
  }
});

test('a production domain is not excused by a word that merely contains "test"', () => {
  // The failure this guards: reading a real shop as staging would silently
  // downgrade "takes no money" from a failure to a note.
  for (const host of [
    'theshop.co.uk',
    'www.theshop.co.uk',
    'shop.theshop.com',
    'site-tester.co.uk',
    'contest.co.uk',
    'devon-crafts.co.uk',
    'bestacademy.com',
    'protest.org',
  ]) {
    assert.equal(isNonProductionHost(host), false, host);
  }
  for (const odd of [undefined, null, '', 0]) assert.equal(isNonProductionHost(odd), false);
});

test('every provider in the table is matchable and anchored', () => {
  // A row with neither a host nor a label can never be reported, and an
  // unanchored host pattern is the lookalike bug above waiting to happen.
  for (const p of PAYMENT_PROVIDERS) {
    assert.ok(p.name, 'a provider row has no name');
    assert.ok(p.host || p.text, `${p.name} has neither a host nor a label to match on`);
    if (p.host) {
      assert.match(p.host.source, /^\(\^\|\\\.\)/, `${p.name}'s host pattern is not anchored at the start`);
      assert.match(p.host.source, /\$$/, `${p.name}'s host pattern is not anchored at the end`);
    }
  }
  const dupes = PAYMENT_PROVIDERS.map((p) => p.name).filter((n, i, a) => a.indexOf(n) !== i);
  assert.deepEqual(dupes, [], 'the same provider is listed twice');
});
