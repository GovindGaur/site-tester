// A canonical on another host, and placeholder copy, found by the in-page SEO audit.
//
// A live shop served /beds with its canonical and hreflang pointing
// at https://staging.test/ — a local domain baked into a cached template. The audit
// said only "the set never names this page" and nothing about the canonical, the
// one tag that asks search engines to drop the page. Its "Lorem ipsum" meta
// descriptions and blog copy went unreported too.

import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { auditSeo } from '../lib/audits.js';

let browserUsable = null;
async function browserAvailable() {
  if (browserUsable === null) {
    try {
      const b = await chromium.launch({ headless: true });
      await b.close();
      browserUsable = true;
    } catch {
      browserUsable = false;
    }
  }
  return browserUsable;
}

async function audit(head, body = '<h1>Beds</h1><p>Hand-made in Britain.</p>') {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.route('https://shop.test/**', (route) =>
      route.fulfill({ contentType: 'text/html', body: `<!doctype html><html><head><title>Beds | Example Store</title>${head}</head><body>${body}</body></html>` })
    );
    await page.goto('https://shop.test/beds');
    return await auditSeo(page);
  } finally {
    await browser.close();
  }
}

const ids = (seo) => seo.findings.map((f) => f.id);

test('a canonical on another host is reported, and hreflang says why it fails', async (t) => {
  if (!(await browserAvailable())) return t.skip('no Chromium available');
  const seo = await audit(
    '<link rel="canonical" href="https://staging.test/beds">' +
      '<link rel="alternate" hreflang="en-GB" href="https://staging.test/beds">' +
      '<link rel="alternate" hreflang="x-default" href="https://staging.test/beds">'
  );
  const canonical = seo.findings.find((f) => f.id === 'canonical-other-host');
  assert.ok(canonical, `found: ${ids(seo)}`);
  assert.match(canonical.detail, /staging\.test\/beds/);
  assert.match(seo.findings.find((f) => f.id === 'hreflang-invalid').detail, /another host \(staging\.test\)/);
});

test('a canonical on this host, or its www twin, is not', async (t) => {
  if (!(await browserAvailable())) return t.skip('no Chromium available');
  assert.ok(!ids(await audit('<link rel="canonical" href="/beds">')).includes('canonical-other-host'));
  assert.ok(!ids(await audit('<link rel="canonical" href="https://www.shop.test/beds">')).includes('canonical-other-host'));
});

test('Lorem ipsum is reported with where it was found', async (t) => {
  if (!(await browserAvailable())) return t.skip('no Chromium available');
  const seo = await audit(
    '<link rel="canonical" href="/beds"><meta name="description" content="Lorem ipsum dolor sit amet.">',
    '<h1>Beds</h1><p>Lorem ipsum dolor sit amet, consectetur.</p>'
  );
  const found = seo.findings.find((f) => f.id === 'placeholder-text');
  assert.ok(found, `found: ${ids(seo)}`);
  assert.equal(
    found.detail,
    'Placeholder "Lorem ipsum" text in the meta description and the page text: "Lorem ipsum dolor sit amet, consectetur.…"'
  );

  assert.ok(!ids(await audit('<link rel="canonical" href="/beds">')).includes('placeholder-text'));
});
