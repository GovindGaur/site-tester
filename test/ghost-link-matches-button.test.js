import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// The Compare action on a Design Match site row is a link, not a button — it
// navigates, and middle-click should work. But it stands in `.acts` beside four
// real buttons, so it has to look like one.
//
// dashboard.css writes its button rules as `button.ghost` rather than `.ghost`,
// deliberately: the bare `button` rule underneath gives every button the lime
// fill, and `.ghost` exists to take it back off. An anchor never had the fill to
// take off, so it cannot share those selectors and needs `a.ghost` spelling the
// same box out.
//
// Which means two blocks now describe one appearance. This is what notices when
// only one of them is edited — the failure it catches is silent, because a
// restyled ghost button and an unrestyled ghost link both render fine, just not
// as each other.

const CSS = readFileSync(new URL('../web/styles/dashboard.css', import.meta.url), 'utf8');

/**
 * The declarations of one rule, as a map. Not a CSS parser: it wants the block
 * that starts at exactly this selector, which is enough here because every
 * selector asked about below is unique in the file — asserted, so a second copy
 * appearing is a failure rather than a silently ignored one.
 */
function declarations(selector) {
  const starts = [...CSS.matchAll(new RegExp(`^\\s*${selector.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\$&')}\\s*\\{`, 'gm'))];
  assert.equal(starts.length, 1, `expected exactly one \`${selector}\` rule, found ${starts.length}`);
  const from = starts[0].index + starts[0][0].length;
  const to = CSS.indexOf('}', from);
  assert.ok(to > from, `\`${selector}\` has no closing brace`);
  const out = new Map();
  for (const decl of CSS.slice(from, to).split(';')) {
    const at = decl.indexOf(':');
    if (at === -1) continue;
    out.set(decl.slice(0, at).trim(), decl.slice(at + 1).trim().replace(/\s+/g, ' '));
  }
  return out;
}

/**
 * The two rules describe the same appearance. `props` is named at each call
 * rather than taken from a shared list, so that a property disappearing from
 * the button side fails here instead of quietly dropping out of the comparison
 * — "they agree on nothing" is the reading of "they match" that means nothing.
 */
function assertSameLook(buttonSelector, linkSelector, props) {
  const button = declarations(buttonSelector);
  const link = declarations(linkSelector);
  for (const prop of props) {
    assert.ok(button.has(prop), `${buttonSelector} no longer declares ${prop} — is this comparison still right?`);
    assert.equal(
      link.get(prop),
      button.get(prop),
      `${linkSelector} { ${prop} } must match ${buttonSelector} — it sits in the same row`
    );
  }
}

test('the ghost link is drawn exactly like a ghost button', () => {
  // `a.ghost` repeats the base `button` geometry too, because there is no bare
  // `a` rule for it to inherit padding and font from the way a button does.
  const base = declarations('button');
  const link = declarations('a.ghost');
  for (const prop of ['padding', 'font-size', 'font-weight', 'border-radius']) {
    assert.equal(link.get(prop), base.get(prop), `a.ghost { ${prop} } must match the base button rule`);
  }
  assertSameLook('button.ghost', 'a.ghost', ['background', 'color', 'border', 'box-shadow']);
});

test('the ghost link hovers like a ghost button', () => {
  assertSameLook('button.ghost:hover', 'a.ghost:hover', ['background', 'border-color', 'color']);
});

test('the small ghost link is shrunk like a small ghost button', () => {
  assertSameLook('button.sm', 'a.ghost.sm', ['padding', 'font-size']);
});

test('the ghost link drops the underline and centres its own label', () => {
  // Not shared with the button rule — a button has no underline to remove and
  // centres its label on its own. These are the two things an anchor in a flex
  // row gets wrong by default, so they are asserted outright rather than by
  // comparison.
  const link = declarations('a.ghost');
  assert.equal(link.get('text-decoration'), 'none');
  assert.equal(link.get('display'), 'inline-flex', '.acts is a flex row; inline-block would not stretch alike');
  assert.equal(link.get('align-items'), 'center');
});

test('the rule is inside @layer legacy, so a utility still outranks it', () => {
  // The whole file is wrapped, and the wrapper is what lets Tailwind on
  // converted markup win. A rule added after the closing brace would quietly
  // outrank every utility on the page.
  const layerAt = CSS.indexOf('@layer legacy');
  const ruleAt = CSS.search(/^\s*a\.ghost\s*\{/m);
  const closeAt = CSS.lastIndexOf('}');
  assert.ok(layerAt !== -1 && ruleAt > layerAt && ruleAt < closeAt);
});
