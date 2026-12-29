// The projection from auditSeo()'s return onto the stored page record.
//
// This file exists because of a bug it would have caught. `hreflang` was added
// to lib/audits.js and consumed by the cross-page hreflang-no-return rule in
// lib/issues.js, but the projection in lib/tester.js is an explicit field list
// and nobody added it there. The rule was dead on every real crawl for as long
// as it existed, and its own unit tests passed the whole time — they hand-build
// a seoMeta shaped the way the *audit* returns it, not the way the *crawler*
// stores it, so the missing link in the middle was invisible to them.
//
// The lesson generalises: a test that builds its own input cannot prove the
// thing that produces that input agrees with it. These tests check the seam.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { seoMetaFrom, SEO_META_KEYS } from '../lib/tester.js';

/** Exactly what auditSeo() resolves with — see the return at the end of its
 *  page.evaluate() in lib/audits.js. */
const auditReturn = {
  findings: [{ id: 'missing-title', detail: 'Page has no <title>' }],
  title: 'A title',
  description: 'A description',
  h1: 'A heading',
  h1Count: 1,
  canonical: 'https://x.test/',
  markup: { openGraph: true, twitterCard: false, jsonLd: 1 },
  hreflang: [{ lang: 'fr', href: 'https://x.test/fr' }],
};

test('every value the audit reports survives into the stored meta', () => {
  const meta = seoMetaFrom(auditReturn);
  for (const key of SEO_META_KEYS) {
    assert.deepEqual(meta[key], auditReturn[key], `seoMeta dropped "${key}"`);
  }
});

test('hreflang specifically survives — the field this file was written for', () => {
  const meta = seoMetaFrom(auditReturn);
  assert.deepEqual(meta.hreflang, [{ lang: 'fr', href: 'https://x.test/fr' }]);
});

test('the findings array is not copied into the stored meta', () => {
  // It is handled separately and would otherwise be duplicated into every
  // page record and into the stored crawl payload.
  assert.equal('findings' in seoMetaFrom(auditReturn), false);
});

test('the projection has not fallen behind what the audit returns', () => {
  // The real guard. auditSeo() runs inside a browser and cannot be called here,
  // so its return shape is read from the source: every key in the object it
  // resolves with must either be carried by the projection or be one of the two
  // deliberately handled elsewhere. A field added to the audit and forgotten
  // here fails this test instead of silently disabling whatever consumes it.
  const src = readFileSync(new URL('../lib/audits.js', import.meta.url), 'utf8');
  const start = src.indexOf('export async function auditSeo');
  assert.ok(start > -1, 'auditSeo not found');
  // The error-path fallback at the end of auditSeo lists the same shape, and is
  // the one place the full key set appears as a flat literal.
  const tail = src.slice(start);
  const open = tail.indexOf('.catch((err) => ({');
  assert.ok(open > -1, 'auditSeo error-path fallback not found');
  // Bounded to the fallback literal alone. Read to the end of the object rather
  // than to the end of the function: an unbounded slice also swallowed the
  // `id`/`detail` pairs inside the findings array and reported them as dropped
  // fields, which is a failure about the test rather than about the code.
  const fallback = tail.slice(open, tail.indexOf('}));', open));
  const keys = [...fallback.matchAll(/^\s{6}([a-zA-Z][a-zA-Z0-9]*):/gm)].map((m) => m[1]);
  assert.ok(keys.length > 3, `could not read the audit's shape, got ${JSON.stringify(keys)}`);

  // `findings` and `error` are read straight off the audit result by the
  // caller; `imageCount` is stored as record.imageCount, beside seoMeta rather
  // than inside it. None of the three belongs in this projection.
  const handledElsewhere = new Set(['findings', 'error', 'imageCount']);
  const missing = keys.filter((k) => !handledElsewhere.has(k) && !SEO_META_KEYS.includes(k));
  assert.deepEqual(
    missing,
    [],
    `auditSeo returns ${missing.join(', ')} but seoMetaFrom does not carry it — ` +
      'add it to seoMetaFrom and SEO_META_KEYS, or to handledElsewhere here if it is deliberate'
  );
});
