// What may be stored on a site as its design.
//
// parseFigmaTarget is an extractor: it scrapes a file key out of whatever was
// pasted, and is lenient on purpose, because in the Compare form a key that
// turns out to be wrong just fails to fetch and nothing is kept.
//
// A site's `figma_url` is different. It is stored, shown back as the design that
// site is measured against, and handed to the Compare view when somebody clicks
// the row's button — so it is held to actually being a Figma URL, by
// isFigmaShareLink. These tests pin the difference between the two, because the
// lenient one passing a string is not a bug and the strict one passing the same
// string is.
import test from 'node:test';
import assert from 'node:assert/strict';
import { isFigmaShareLink, parseFigmaTarget } from '../lib/visualdiff.js';

test('real Figma share links are accepted', () => {
  for (const url of [
    'https://www.figma.com/design/abc123/Thing',
    'https://figma.com/file/abc123/Thing',
    'https://www.figma.com/board/abc123/Thing',
    'https://www.figma.com/proto/IJDyhCz3yMTCIUZhTMZ9fU/Home-Viewing-Service?node-id=14024-600',
  ]) {
    assert.ok(isFigmaShareLink(url), url);
  }
});

test('a URL that merely mentions figma.com is refused', () => {
  // Each of these passes parseFigmaTarget, which is exactly why this check
  // exists: the substring match cannot tell a hostname from a query string.
  const sneaky = [
    'https://evil.example.com/?next=figma.com/design/abc123',
    'https://notfigma.com/design/abc123',
    'javascript:alert(1)//figma.com/design/abc123',
  ];
  for (const url of sneaky) {
    assert.ok(parseFigmaTarget(url).fileKey, `precondition: the parser accepts ${url}`);
    assert.ok(!isFigmaShareLink(url), url);
  }
});

test('a lookalike hostname is refused', () => {
  // `figma.com.attacker.net` ends with neither `figma.com` nor `.figma.com`
  // once the hostname is parsed rather than matched as text.
  assert.ok(!isFigmaShareLink('https://figma.com.attacker.net/design/abc123'));
  assert.ok(!isFigmaShareLink('https://xfigma.com/design/abc123'));
});

test('a real Figma subdomain is allowed', () => {
  // A suffix of a parsed hostname is a genuine subdomain, unlike a suffix of
  // arbitrary text — so this is safe to allow and would be wrong to refuse.
  assert.ok(isFigmaShareLink('https://embed.figma.com/design/abc123/Thing'));
});

test('figma.com without a file is refused', () => {
  // The host is right but there is no design to fetch, so storing it would give
  // the Compare button nothing to open.
  assert.ok(!isFigmaShareLink('https://www.figma.com/'));
  assert.ok(!isFigmaShareLink('https://www.figma.com/files/recent'));
});

test('junk is refused rather than thrown on', () => {
  for (const url of ['not a url', '', null, undefined, 'ftp://figma.com/design/abc']) {
    assert.equal(isFigmaShareLink(url), false, String(url));
  }
});
