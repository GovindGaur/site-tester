// What each SEO finding *means*: how bad it is, what it belongs with, and what
// to do about it.
//
// The crawl (lib/audits.js) decides whether a rule fired on a page; this file
// decides how that reads to a person. They are deliberately separate — the audit
// runs inside the browser and has no business carrying paragraphs of advice, and
// the wording here changes far more often than the detection does.
//
// Every id auditSeo() can emit must appear below, plus the site-wide duplicate
// rules lib/issues.js raises by comparing pages against each other. An id with
// no entry still renders (see ruleFor) rather than vanishing from the dashboard,
// because a finding nobody classified is still a finding.
//
// Two checks here are not SEO findings at all — `broken-image` and
// `broken-external-link`. They are in this catalogue because the tab this file
// feeds is the site audit, not a search report: it is the one screen that turns
// a pile of per-page findings into a list of things to fix, with a severity, a
// fix and a Send to ClickUp button on each. Broken images and dead outbound
// links were the last two categories still shown as one raw row per page — seven
// near-identical lines for one template fault — so they were folded in here
// rather than given a second grouping engine of their own. Their tabs are gone:
// one fault, one place.

/** Worst first. The dashboard groups and orders by this. */
export const SEVERITIES = ['critical', 'warning', 'notice'];

// Named so a filter chip reads as a part of the site rather than as a part of
// the codebase: someone fixing "Meta tags" knows where to go.
export const CATEGORIES = [
  'Crawlability',
  'Meta tags',
  'Content',
  'Images',
  // Links, redirects and the protocol they use. Separate from Crawlability
  // because fixing one is a template change and fixing the other is a server
  // rule, and they are usually different people.
  'Links & redirects',
];

/**
 * What one finding of a check actually counts.
 *
 * Nearly every rule here fires at most once per page, so a row saying "11 pages"
 * is exact and `pages` is the default. Two do not, and left to the default both
 * would print a number under a column headed "Affected pages" that is not a
 * number of pages:
 *
 *   images  keyed on page *and* image, so one page can hold five findings —
 *           "12 broken images across 7 pages", never "12 pages"
 *   links   keyed on the dead URL, and the pages linking to it are in the
 *           detail — so there is no page count to give, and `perPage` is false
 *           rather than reporting the link count under a page heading
 *
 * `column` names the drill-down's first column, which is the page for most
 * checks and the dead address for a broken link.
 */
export const UNITS = {
  pages: { one: 'page', many: 'pages', column: 'Page', perPage: true },
  images: { one: 'broken image', many: 'broken images', column: 'Page', perPage: true },
  links: { one: 'broken link', many: 'broken links', column: 'Link', perPage: false },
  // The two grouped tabs that are not SEO and count more than one thing a page
  // (lib/rulegroups/). A JS error is keyed per page *and* message, and an axe
  // violation per page *and* element, so both are the `images` situation: "40
  // JavaScript errors across 21 pages", never "40 pages".
  errors: { one: 'JavaScript error', many: 'JavaScript errors', column: 'Page', perPage: true },
  elements: { one: 'failing element', many: 'failing elements', column: 'Page', perPage: true },
};

/**
 * `one` / `many` are the grouped headline. `{n}` stands in for the number of
 * findings and `{pages}` for how many pages they are spread over, already
 * pluralised ("1 page", "7 pages"). Written the way the finding would be said
 * out loud, so the row is a sentence and not a rule id with a number beside it.
 */
export const SEO_RULES = {
  /* ---------------- Meta tags ---------------- */

  'missing-title': {
    name: 'No title tag',
    severity: 'critical',
    category: 'Meta tags',
    one: '1 page has no title tag',
    many: "{n} pages don't have a title tag",
    why: 'The title is the clickable line in search results and the name of the browser tab. With none, Google invents one from the page content — usually badly.',
    impact: 'Search result headline lost',
    fix: 'Add a unique <title> of roughly 50–60 characters to the page template, leading with what the page is actually about.',
  },
  'short-title': {
    name: 'Title is too short',
    severity: 'warning',
    category: 'Meta tags',
    one: '1 page has a very short title',
    many: '{n} pages have a very short title',
    why: 'A title under 10 characters wastes the strongest on-page signal there is, and tells a searcher almost nothing about the page.',
    impact: 'Weak search relevance',
    fix: 'Expand the title to describe the page properly — the product or topic, then the brand. Aim for 50–60 characters.',
  },
  'long-title': {
    name: 'Title will be truncated',
    severity: 'notice',
    category: 'Meta tags',
    one: '1 page has a title that will be truncated',
    many: '{n} pages have a title that will be truncated',
    why: 'Search results cut titles off around 60 characters, so anything past that is written for nobody.',
    impact: 'Headline cut off in results',
    fix: 'Trim the title to under 60 characters, keeping the important words at the front where they survive the cut.',
  },
  'missing-meta-description': {
    name: 'No meta description',
    severity: 'warning',
    category: 'Meta tags',
    one: "1 page doesn't have a meta description",
    many: "{n} pages don't have meta descriptions",
    why: "The description is the sales copy under the link in search results. Without one Google scrapes whatever text it finds, which is often a cookie banner or a menu.",
    impact: 'Snippet written by Google',
    fix: 'Add a meta description of 120–160 characters that says what the page offers and gives a reason to click.',
  },
  'empty-meta-description': {
    name: 'Empty meta description',
    severity: 'warning',
    category: 'Meta tags',
    one: '1 page has an empty meta description',
    many: '{n} pages have an empty meta description',
    why: 'The tag is on the page but has no content — usually a CMS field nobody filled in. It counts for exactly as much as having no tag at all.',
    impact: 'Snippet written by Google',
    fix: 'Fill in the description field in the CMS for these pages, or remove the empty tag so the template stops emitting it.',
  },
  'long-meta-description': {
    name: 'Meta description will be truncated',
    severity: 'notice',
    category: 'Meta tags',
    one: '1 page has a meta description that will be truncated',
    many: '{n} pages have a meta description that will be truncated',
    why: 'Descriptions are cut off around 160 characters, so a longer one ends mid-sentence in the search result.',
    impact: 'Snippet cut off in results',
    fix: 'Shorten the description to under 160 characters, making sure the call to action is not the part that gets cut.',
  },
  'duplicate-title': {
    name: 'Duplicate title',
    severity: 'critical',
    category: 'Meta tags',
    one: '1 page shares its title with another page',
    many: '{n} pages share a title with another page',
    why: 'Identical titles leave search engines unable to tell the pages apart, so they compete with each other and the weaker ones get dropped from the index.',
    impact: 'Pages compete with each other',
    fix: 'Give every page its own title. On product and category templates, build it from the page data rather than a fixed string.',
  },
  'duplicate-description': {
    name: 'Duplicate meta description',
    severity: 'warning',
    category: 'Meta tags',
    one: '1 page shares its meta description with another page',
    many: '{n} pages share a meta description with another page',
    why: 'The same description under several results makes them look interchangeable, and a template default is rarely accurate for any of them.',
    impact: 'Weaker click-through',
    fix: 'Write descriptions per page, or generate them from the page content instead of repeating a site-wide default.',
  },

  /* ---------------- Crawlability ---------------- */

  'missing-canonical': {
    name: 'No canonical link',
    severity: 'warning',
    category: 'Crawlability',
    one: '1 page has no canonical link',
    many: "{n} pages don't have a canonical link",
    why: 'Without a canonical, the same page reached through tracking parameters or a trailing slash looks like several different pages, splitting its ranking between them.',
    impact: 'Duplicate-content risk',
    fix: 'Add <link rel="canonical"> to the page head, pointing at the clean, preferred URL for that page.',
  },
  'empty-canonical': {
    name: 'Canonical link has no href',
    severity: 'critical',
    category: 'Crawlability',
    one: '1 page has a canonical link with no href',
    many: '{n} pages have a canonical link with no href',
    why: 'A canonical tag with nothing in it is worse than none: it is a broken directive, and how a crawler resolves it is anyone’s guess.',
    impact: 'Canonical signal ignored',
    fix: 'Either populate the href with the page’s own URL or remove the tag until the template can fill it in.',
  },
  'canonical-other-host': {
    name: 'Canonical points at another host',
    severity: 'critical',
    category: 'Crawlability',
    one: '1 page names a page on another host as its canonical',
    many: '{n} pages name a page on another host as their canonical',
    why: 'The canonical tells search engines which URL is the real one. Pointing it at another host hands this page’s ranking to that host and asks for this one to be dropped. Usually a staging or local domain that leaked into a cached template.',
    impact: 'Page asks to be dropped from search',
    fix: 'Point the canonical at the page’s own URL on this site. If the address comes from configuration (a base URL or site domain setting), correct it there and clear the page cache.',
  },
  noindex: {
    name: 'Marked noindex',
    severity: 'critical',
    category: 'Crawlability',
    one: '1 page in sitemap.xml is marked noindex',
    many: '{n} pages in sitemap.xml are marked noindex',
    why: 'The sitemap asks search engines to index the page and the page tells them not to. One of the two is wrong. A hidden page kept out of the sitemap is not reported here — that is a site being consistent, and only the contradiction is a fault.',
    impact: 'Sitemap contradicts the page',
    fix: 'Decide which is right. If the page should rank, remove the noindex from its robots meta tag; if it should stay hidden, take it out of sitemap.xml.',
  },

  /* ---------------- Content ---------------- */

  'missing-h1': {
    name: 'No H1 heading',
    severity: 'critical',
    category: 'Content',
    one: '1 page has no H1 heading',
    many: "{n} pages don't have an H1 heading",
    why: 'The H1 is the page’s headline — the main statement of what it covers. Without one, both readers and crawlers have to infer the subject from the body copy.',
    impact: 'Page topic unclear to crawlers',
    fix: 'Add exactly one H1 per page carrying the page’s main subject. Styling a smaller heading is a CSS job, not a reason to demote the tag.',
  },
  'multiple-h1': {
    name: 'More than one H1',
    severity: 'warning',
    category: 'Content',
    one: '1 page has more than one H1',
    many: '{n} pages have more than one H1',
    why: 'Several H1s give the page several competing headlines, so none of them reads as the main one.',
    impact: 'Diluted page topic',
    fix: 'Keep one H1 and demote the rest to H2 or H3, so the headings describe a hierarchy rather than a list.',
  },

  /* ---------------- Images ---------------- */

  'broken-image': {
    name: 'Broken image',
    severity: 'critical',
    category: 'Images',
    // Counted per image rather than per page: one template can break five at
    // once, and "5 pages" would understate the work by a factor of the gallery.
    unit: 'images',
    one: '1 page has a broken image',
    many: '{n} broken images across {pages}',
    // One image per page is the common case on a real site, and "7 broken images
    // across 7 pages" reads like a tool that cannot count. Only the plural form
    // needs this — `one` is already page-shaped.
    same: '{pages} have a broken image',
    // Only images that genuinely will not load reach this check. An <img> with
    // an empty src is not one and is not reported at all — see isEmptySrcKey in
    // lib/issues.js for why it used to be, and what that cost.
    why: 'The page asks for an image the server does not return, so a visitor gets a placeholder or a gap where something was meant to be. Unlike most findings here this one is visible to anybody who opens the page, which is why it is graded critical — it reads as a site nobody is looking after.',
    impact: 'Visible gap on the page',
    fix: 'Find what the src points at on each page. Usually the file was renamed, moved between environments, or never uploaded — restore it or point the src where it went. If the image is no longer wanted, remove the tag rather than leaving it to 404.',
  },
  'missing-alt': {
    name: 'Images with no alt attribute',
    severity: 'warning',
    category: 'Images',
    one: '1 page has images with no alt attribute',
    many: '{n} pages have images with no alt attribute',
    why: 'Alt text is what a screen reader announces and what image search indexes. A missing attribute is invisible content; note that a deliberately empty alt="" is correct for decoration and is not flagged.',
    impact: 'Images unreadable and inaccessible',
    fix: 'Describe what the image shows, in a few words. For purely decorative images set alt="" so assistive technology skips them.',
  },

  /* ---------------- Links & redirects ---------------- */
  'broken-external-link': {
    name: 'Broken external link',
    severity: 'warning',
    category: 'Links & redirects',
    // Keyed on the dead address, not on the pages carrying it — one dead link in
    // a footer is one link to change, not forty pages of work. Which pages point
    // at it is on the row's own detail.
    unit: 'links',
    one: '1 external link is broken',
    many: '{n} external links are broken',
    why: 'These links point at another site, and that site no longer answers. The dead end is on your page even though the fault is not, and a visitor who clicks one has left. Links refused with a 401, 403 or 429 are deliberately not counted — that is bot protection rather than breakage, and the page opens perfectly for a person.',
    impact: 'Dead end for visitors',
    fix: 'Point each link at whatever replaced the page, or remove it. The other site is not yours to fix, so linking somewhere that works is the whole job. A link that has been dead a while is usually worth replacing rather than chasing.',
  },
  'insecure-http-link': {
    name: 'Insecure HTTP link',
    severity: 'critical',
    category: 'Links & redirects',
    one: '1 page links to http:// from a secure page',
    many: '{n} pages link to http:// from a secure page',
    why: 'The site is served over HTTPS but these links are not. A browser either blocks them or warns about the page, and the protection the certificate bought is lost at the click.',
    impact: 'Browser blocks or warns',
    fix: 'Change the href to https://. If the target has no certificate of its own, link to something that has.',
  },
  'temporary-redirect': {
    name: 'Temporary redirect',
    severity: 'warning',
    category: 'Links & redirects',
    one: '1 page answers with a temporary redirect',
    many: '{n} pages answer with a temporary redirect',
    why: 'A 302 or 307 tells search engines the move is temporary, so they keep the old URL indexed and pass its ranking to nothing. Almost every redirect on a live site is meant to be permanent.',
    impact: 'Ranking stays on the old URL',
    fix: 'Change the status to 301 unless the redirect really is temporary — an A/B test or a country splash, not a page that moved.',
  },
  'redirect-chain': {
    name: 'Redirect chain',
    severity: 'warning',
    category: 'Links & redirects',
    one: '1 page is reached through a chain of redirects',
    many: '{n} pages are reached through a chain of redirects',
    why: 'Each hop costs a round trip and loses a little ranking signal, and crawlers give up after a few. A chain usually means one redirect rule was layered on another over time.',
    impact: 'Slower, and signal lost per hop',
    fix: 'Point the first URL straight at the final one so there is a single hop, and update the internal links still using the old address.',
  },
  'nofollow-internal-link': {
    name: 'Nofollow on an internal link',
    severity: 'warning',
    category: 'Links & redirects',
    one: '1 page nofollows a link to a page in sitemap.xml',
    many: '{n} pages nofollow links to pages in sitemap.xml',
    why: 'The sitemap asks for the target to be indexed, and the link refuses to pass it any ranking value. Nofollow on a basket, a login or a filter is deliberate and is not reported — only links to pages the site has itself asked to have indexed.',
    impact: 'Indexed page gets no link value',
    fix: 'Remove rel="nofollow" from links pointing at pages listed in sitemap.xml, or take those pages out of the sitemap if they are not meant to rank.',
  },

  /* ---------------- Crawlability: links, sitemap, hreflang ---------------- */
  'broken-internal-link': {
    name: 'Broken internal link',
    severity: 'critical',
    category: 'Crawlability',
    one: '1 page links to a page that is broken',
    many: '{n} pages link to a page that is broken',
    why: 'The link points at a URL on this site that answers with an error. A visitor hits a dead end and a crawler wastes budget on it — and unlike a broken external link this one is entirely yours to fix.',
    impact: 'Dead end for visitors and crawlers',
    fix: 'Point the link at a live URL or remove it. If the target moved, redirect the old address as well as fixing the link.',
  },
  'orphan-page': {
    name: 'Not linked from anywhere',
    severity: 'warning',
    category: 'Crawlability',
    one: '1 page is in the sitemap but nothing links to it',
    many: '{n} pages are in the sitemap but nothing links to them',
    why: 'The sitemap asks search engines to index the page, but nothing on the site links to it. Internal links are a ranking signal, and a page with none reads as one nobody thought worth pointing at.',
    impact: 'Listed but unreachable by crawl',
    fix: 'Link the page from where it belongs — a category, a menu, a related-items block. If it is not worth linking, take it out of the sitemap.',
  },
  'sitemap-bad-url': {
    name: 'Wrong URL in sitemap.xml',
    severity: 'critical',
    category: 'Crawlability',
    one: '1 URL in sitemap.xml should not be there',
    many: '{n} URLs in sitemap.xml should not be there',
    why: 'A sitemap lists pages you want indexed exactly as they are. These error, redirect elsewhere, or carry noindex — so the file asks search engines to index pages the site itself refuses to serve.',
    impact: 'Sitemap contradicts the site',
    fix: 'Remove URLs that error or carry noindex, and list the final address for anything that redirects.',
  },
  'hreflang-invalid': {
    name: 'Invalid hreflang',
    severity: 'warning',
    category: 'Crawlability',
    one: '1 page has an hreflang problem',
    many: '{n} pages have an hreflang problem',
    why: 'The language or region code is not a real one, or the set never names the page itself. Either way search engines discard the whole set, so none of the translations end up connected.',
    impact: 'Translations not linked',
    fix: 'Use valid ISO codes (en, en-GB, fr-CA) and include a self-referencing tag on every page in the set.',
  },
  'hreflang-no-return': {
    name: 'Hreflang has no return tag',
    severity: 'warning',
    category: 'Crawlability',
    one: '1 page points at a translation that does not point back',
    many: '{n} pages point at a translation that does not point back',
    why: 'Hreflang has to be mutual. If A names B but B never names A, search engines ignore the pairing and treat the two as unrelated duplicates.',
    impact: 'Pairing ignored as one-sided',
    fix: 'Add the matching hreflang tag on the page being pointed at, naming the page that points to it.',
  },
  'multiple-canonical': {
    name: 'More than one canonical',
    severity: 'critical',
    category: 'Crawlability',
    one: '1 page declares more than one canonical URL',
    many: '{n} pages declare more than one canonical URL',
    why: 'Two canonical tags contradict each other, so search engines ignore both and pick a version themselves. Usually a template and a plugin each adding one.',
    impact: 'Canonical ignored entirely',
    fix: 'Leave exactly one canonical tag — find whichever of the template or the plugin adds the second and switch it off.',
  },
  'meta-nofollow': {
    name: 'Marked nofollow',
    severity: 'warning',
    category: 'Crawlability',
    one: '1 page in sitemap.xml is marked nofollow',
    many: '{n} pages in sitemap.xml are marked nofollow',
    why: 'The sitemap asks search engines to index the page, and the page then refuses to let them follow anything on it. Pages reachable only from here stop being discovered. A nofollow page kept out of the sitemap is deliberate and is not reported.',
    impact: 'Sitemap contradicts the page',
    fix: 'Check whether the nofollow is deliberate. If not, remove it from the robots meta tag — it is often a staging setting that shipped.',
  },
  'url-underscore': {
    name: 'Underscores in the URL',
    severity: 'notice',
    category: 'Crawlability',
    one: '1 page has underscores in its URL',
    many: '{n} pages have underscores in their URLs',
    why: 'Search engines treat a hyphen as a word separator and an underscore as a joiner, so my_page reads as one word rather than two.',
    impact: 'Words in the URL not read',
    fix: 'Use hyphens in new URLs. Worth fixing on pages you are changing anyway, not worth a site-wide redirect on its own.',
  },

  /* ---------------- Content ---------------- */
  'h1-equals-title': {
    name: 'H1 is the same as the title',
    severity: 'notice',
    category: 'Content',
    one: '1 page has an H1 identical to its title tag',
    many: '{n} pages have an H1 identical to their title tag',
    why: 'Not harmful, but a wasted slot. The title is written for the search result and the H1 for the reader already on the page; one string for both spends two chances to describe the page on one phrasing.',
    impact: 'A describing slot wasted',
    fix: 'Keep the keyword in both, but write the H1 for somebody on the page and the title for somebody choosing between results.',
  },
  'jsonld-invalid': {
    name: 'Invalid structured data',
    severity: 'warning',
    category: 'Content',
    one: '1 page has structured data that does not parse',
    many: '{n} pages have structured data that does not parse',
    why: 'The JSON-LD block is malformed, or is missing the @context or @type that say what it describes. Search engines discard the whole block, so the rich result it was added for never appears.',
    impact: 'Rich result will not show',
    fix: 'Validate the block and make sure it carries both @context and @type. Note this checks that the markup parses and is typed — not that every property Google wants is present.',
  },
  'placeholder-text': {
    name: 'Placeholder text',
    severity: 'warning',
    category: 'Content',
    one: '1 page still shows "Lorem ipsum" placeholder text',
    many: '{n} pages still show "Lorem ipsum" placeholder text',
    why: 'Template filler that was never replaced. Visitors read it as an unfinished site, and in a title or meta description it is what search results show.',
    impact: 'Site looks unfinished',
    fix: 'Replace it with the real copy, or hide the block until the copy exists.',
  },
};

// A rule the crawl reported but nobody has classified yet. Treated as a warning
// in its own category so it is visible and filterable, rather than silently
// dropped from a dashboard that claims to list everything.
const fallback = (id) => ({
  name: `Failed the "${id}" check`,
  severity: 'warning',
  category: 'Other',
  one: `1 page failed the "${id}" check`,
  many: `{n} pages failed the "${id}" check`,
  why: '',
  // Empty rather than a guess. An unclassified rule is one this catalogue has
  // never heard of, so any consequence written here would be invented — and the
  // Impact column renders an em-dash for it, which says "not known" honestly.
  impact: '',
  fix: '',
  unclassified: true,
});

/** The catalogue entry for a rule id, always returning something usable. */
export function ruleFor(id) {
  return SEO_RULES[id] || fallback(id);
}

/** What a rule entry counts in — see UNITS. Pages unless it says otherwise. */
export const unitOfRule = (rule) => UNITS[(rule && rule.unit) || 'pages'] || UNITS.pages;

const saidPages = (n) => `${n} ${n === 1 ? 'page' : 'pages'}`;

/**
 * The grouped headline for `n` findings spread over `pages` pages, e.g.
 * "45 pages don't have…" or "12 broken images across 7 pages".
 *
 * `pages` defaults to `n` because on a page-keyed check — which is all but two
 * of them — the two numbers are the same one.
 */
export function ruleHeadline(id, n, pages = n) {
  return headlineOf(ruleFor(id), n, pages);
}

/** ruleHeadline for a rule entry already in hand — see the grouped catalogues. */
export function headlineOf(rule, n, pages = n) {
  // `same` is the phrasing for a check that counts per page *and* happens to
  // have found exactly one per page — where naming both numbers would print the
  // same figure twice. Optional: most checks cannot reach that case.
  const text = n === 1 ? rule.one : rule.same && n === pages ? rule.same : rule.many;
  return text.replace('{n}', String(n)).replace('{pages}', saidPages(pages));
}

/** Every category actually in use, in CATEGORIES order with strays appended. */
export function categoriesOf(ids) {
  return orderCategories(ids.map((id) => ruleFor(id).category), CATEGORIES);
}

function orderCategories(used, order) {
  const set = new Set(used);
  return [...order.filter((c) => set.has(c)), ...[...set].filter((c) => !order.includes(c))];
}

/* The 0–100 health score lived here: a penalty of weighted issues per crawled
 * page, subtracted from 100. It was removed rather than tuned.
 *
 * The number moved with the rule set as much as with the site — adding eighteen
 * checks took one unchanged crawl from 65 to 36 "Poor" — so it told a client
 * their site had collapsed in a week when nothing about the site had changed.
 * Bringing it back needs a baseline per rule, so a check added today cannot
 * retroactively score a site down for faults nobody was looking for yesterday.
 * The severity counts say the same thing without that flaw, and every one of
 * them is a number somebody can open and act on.
 */

/* ---------------- Grouping ---------------- */

// An SEO issue's key is `seo|<url>|<rule>`, built in lib/issues.js. The rule is
// read off the end rather than by position: a URL with a pipe in it would push
// every later segment along, and the rule ids are the one part of the key we
// know can never contain one.
//
// The two non-SEO checks are found by their prefix instead, because their keys
// carry no rule id to read: `img|<page>|<src>` ends in an image address, and
// taking that off the end would make every broken image a check of its own. The
// prefix is the only part of those keys that means anything here, and
// lib/issues.js owns both spellings.
const KEY_PREFIX_RULES = [
  ['img|', 'broken-image'],
  ['ext|', 'broken-external-link'],
];

export const seoRuleIdOf = (key) => {
  const k = String(key || '');
  const match = KEY_PREFIX_RULES.find(([prefix]) => k.startsWith(prefix));
  return match ? match[1] : k.split('|').pop();
};

/**
 * What groupSeoIssues() needs to know about one family of findings.
 *
 * The grouping itself — new against open, the fixed set, the trend, the order —
 * is the same arithmetic whatever is being grouped. What differs is how an
 * issue names the check it belongs to and what that check is called, and that
 * is what a catalogue carries:
 *
 *   idOf(issue)          the check this finding belongs to. Given the whole
 *                        issue, not the key: a failed page carries its kind only
 *                        in `detail`, and the a11y and JS ids are read out of the
 *                        key with the page URL's help (lib/issues.js keyTail).
 *   ruleFor(id, sample)  its entry — name, severity, copy. `sample` is one of the
 *                        findings, for the families whose entries are built from
 *                        the data (a JS error's own message) rather than written
 *                        in advance.
 *   categories           the order the area chips are shown in.
 *
 * lib/rulegroups/ holds the three that are not SEO.
 */
export const SEO_CATALOGUE = {
  idOf: (issue) => seoRuleIdOf(issue.key),
  ruleFor: (id) => ruleFor(id),
  categories: CATEGORIES,
};

/**
 * An SEO issue with its catalogue entry folded in, for the places that show one
 * finding on its own — a single page's list of what is wrong with it — rather
 * than a group of them. Those rows want `name`, not the counted headline: the
 * row is already about one page, so "45 pages don't have…" would be a lie
 * about the thing it labels.
 */
export function describeSeoIssue(issue) {
  const id = seoRuleIdOf(issue.key);
  const rule = ruleFor(id);
  return {
    ...issue,
    ruleId: id,
    name: rule.name,
    severity: rule.severity,
    category: rule.category,
    why: rule.why,
    impact: rule.impact,
    fix: rule.fix,
  };
}

const bySeverityThenSize = (a, b) =>
  SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity) ||
  b.count - a.count ||
  a.id.localeCompare(b.id);

/**
 * Turn one run's flat issue list into the grouped, per-rule shape the dashboard
 * renders: one row per check, carrying how much of the site it affects, how that
 * changed since the previous version, and where it has been over the site's
 * recent runs.
 *
 * Fed the site-audit types — SEO, plus broken images and broken external links.
 * Any issue whose key maps to a rule id works; the name kept the `Seo` in it
 * because every caller and test already says it.
 *
 * @param current  this run's audit issues, evidence already attached
 * @param previous the previous version's audit issues (keys are all that matter)
 * @param history  [{version, keys, rows?}] oldest first, from db.issueHistory
 *                 (`rows` adds url and detail, which some catalogues need)
 * @param catalogue how an issue names its check, and what each check is called
 *                 — SEO_CATALOGUE unless one of lib/rulegroups/ is passed
 */
export function groupSeoIssues({
  current = [],
  previous = [],
  history = [],
  catalogue = SEO_CATALOGUE,
} = {}) {
  const idOf = (issue) => catalogue.idOf(issue);
  // Looked up once per check, not once per finding: a generated entry (a JS
  // error's) is built from the data, and there is no reason to build it 500 times.
  const entries = new Map();
  const entryFor = (id, sample) => {
    if (!entries.has(id)) entries.set(id, catalogue.ruleFor(id, sample));
    return entries.get(id);
  };
  const previousKeys = new Set(previous.map((i) => i.key));
  const currentKeys = new Set(current.map((i) => i.key));

  // Counted once per historical run rather than re-scanned for every rule:
  // a long history on a big site is thousands of keys, and the per-rule loop
  // below would otherwise walk all of them again for each check.
  const historyCounts = history.map((h) => {
    const counts = new Map();
    // `rows` carries url and detail as well as the key, which the families whose
    // check is not in the key need. A history of bare keys still works for the
    // ones whose check is.
    for (const row of h.rows || (h.keys || []).map((key) => ({ key }))) {
      const id = idOf(row);
      counts.set(id, (counts.get(id) || 0) + 1);
    }
    return { version: h.version, counts };
  });

  const pagesByRule = new Map();
  for (const issue of current) {
    const id = idOf(issue);
    const list = pagesByRule.get(id);
    // A page that was already failing this check keeps its history; one that was
    // not is new since the previous version. Both are outstanding either way —
    // the distinction is what makes "+6 new" mean something.
    const page = { ...issue, state: previousKeys.has(issue.key) ? 'open' : 'new' };
    if (list) list.push(page);
    else pagesByRule.set(id, [page]);
  }

  // Pages that have stopped failing a check since the previous version. Where
  // every page has stopped, the rule itself is reported as fixed.
  //
  // The URLs are kept, not just the tally: a fixed row is headlined the same way
  // a failing one is, and on an image check that headline needs both numbers.
  const fixedByRule = new Map();
  for (const issue of previous) {
    if (currentKeys.has(issue.key)) continue;
    const id = idOf(issue);
    const entry = fixedByRule.get(id);
    if (entry) {
      entry.count++;
      if (issue.url) entry.urls.add(issue.url);
    } else {
      fixedByRule.set(id, { count: 1, urls: new Set(issue.url ? [issue.url] : []), sample: issue });
    }
  }

  // How many distinct pages a group touches, which is only the same as how many
  // findings it holds on a check keyed per page.
  const distinctPages = (items) => new Set(items.map((i) => i.url).filter(Boolean)).size;

  const rules = [...pagesByRule.entries()]
    .map(([id, pages]) => {
      const rule = entryFor(id, pages[0]);
      const unit = unitOfRule(rule);
      // Null rather than a number on a check whose findings are not pages — a
      // broken link's `url` is the dead address, and counting those as pages
      // would put a made-up figure under a column headed "pages".
      const pageCount = unit.perPage ? distinctPages(pages) : null;
      return {
        id,
        headline: headlineOf(rule, pages.length, pageCount ?? pages.length),
        severity: rule.severity,
        category: rule.category,
        why: rule.why,
        impact: rule.impact,
        fix: rule.fix,
        // A link to fuller guidance where the catalogue has one — axe's own page
        // for an accessibility rule, React's for a numbered React error. Only
        // present when set, so an SEO row is exactly what it always was.
        ...(rule.fixUrl ? { fixUrl: rule.fixUrl } : {}),
        unclassified: !!rule.unclassified,
        unit,
        count: pages.length,
        pageCount,
        newCount: pages.filter((p) => p.state === 'new').length,
        fixedCount: (fixedByRule.get(id) || { count: 0 }).count,
        trend: historyCounts.map((h) => ({ version: h.version, count: h.counts.get(id) || 0 })),
        // Worst news first: a page that has just started failing is the one
        // somebody wants to look at.
        pages: pages.sort((a, b) => (a.state === b.state ? 0 : a.state === 'new' ? -1 : 1)),
      };
    })
    .sort(bySeverityThenSize);

  const fixed = [...fixedByRule.entries()]
    .filter(([id]) => !pagesByRule.has(id))
    .map(([id, { count, urls, sample }]) => {
      const rule = entryFor(id, sample);
      const unit = unitOfRule(rule);
      return {
        id,
        headline: headlineOf(rule, count, unit.perPage ? urls.size || count : count),
        severity: rule.severity,
        category: rule.category,
        // Carried here as well as on a failing rule: the fixed list prints the
        // count beside the headline, and "3 pages" next to "3 external links are
        // broken" is the row contradicting itself.
        unit,
        count,
      };
    })
    .sort(bySeverityThenSize);

  // The severity tallies count *checks*, not pages — "3 warnings" means three
  // things to go and fix, where the page counts live on the rows themselves and
  // are stated there in words. `issues` and `pages` carry the other two numbers
  // so nothing has to be inferred from a chip.
  const counts = { critical: 0, warning: 0, notice: 0 };
  for (const r of rules) counts[r.severity] = (counts[r.severity] || 0) + 1;

  return {
    counts: {
      ...counts,
      rules: rules.length,
      issues: current.length,
      // Only findings whose URL *is* a page. A broken external link's URL is the
      // dead address on somebody else's server, and counting those here would
      // have the summary claim the audit covered pages that were never crawled.
      pages: distinctPages(current.filter((i) => unitOfRule(entryFor(idOf(i), i)).perPage)),
      fixed: [...fixedByRule.values()].reduce((n, v) => n + v.count, 0),
    },
    categories: orderCategories(
      rules.map((r) => r.category),
      catalogue.categories || []
    ),
    rules,
    fixed,
  };
}
