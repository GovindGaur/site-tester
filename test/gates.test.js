// The entry-gate rule, and the one thing that can go wrong with embedding it.
//
// lib/gates.js holds the rule for what counts as a gate — a consent banner, a
// currency or country picker, a newsletter pop-up — and four callers share it:
// three run it through Playwright, and the fourth (lib/proxy.js) writes it into
// a document as script source. That fourth one is why these tests exist.
import test from 'node:test';
import assert from 'node:assert/strict';
import { HIDE_OVERLAYS, GATE_WATCH_MS, gateScript } from '../lib/gates.js';

test('the rule can be embedded in a script element at all', () => {
  // `<script>` ends at the first `</` the HTML parser meets, wherever it is —
  // a string, a comment, a regular expression. There is no escape for it that
  // is also valid JavaScript outside a string literal, so the only safe answer
  // is for the source not to contain one. If this ever fails, the fix is to
  // rewrite the offending line in HIDE_OVERLAYS, not to mangle it on the way
  // out: an element that closes early puts the rest of the function into the
  // page as text, silently.
  const src = String(HIDE_OVERLAYS);
  assert.doesNotMatch(src, /<\//, 'no sequence that would close the script element');
  assert.doesNotMatch(src, /<!--/, 'and none that would open an HTML comment');
  assert.doesNotThrow(() => gateScript());
});

test('the embedded copy is the rule itself, not a second one written out again', () => {
  const out = gateScript();
  // A distinctive fragment of the real rule. Two copies of this logic drifting
  // apart is the failure the shared module exists to prevent — a modal hidden
  // from the screenshot and left standing in the live pane.
  assert.match(out, /aria-modal/);
  assert.match(out, /currency\|country/);
  assert.ok(out.includes(String(HIDE_OVERLAYS)), 'the function source is embedded verbatim');
});

test('it keeps watching for a while, then stops', () => {
  const out = gateScript();
  // Gates are raised by script a second or two after load, so running once is
  // not enough…
  assert.match(out, /setInterval/);
  assert.ok(out.includes(String(GATE_WATCH_MS)), 'the watch window is stated');
  // …and running forever is too much: the same rule that takes a currency gate
  // down would take down a dialog the viewer opened themselves.
  assert.match(out, /clearInterval/);
});

test('a gate rule that throws does not take the page with it', () => {
  // It runs inside someone else's document, on elements it did not write. A
  // getComputedStyle against something exotic throwing must not stop the rest
  // of the page — including the navigation script injected beside it.
  assert.match(gateScript(), /try\{hide\(\)\}catch/);
});
