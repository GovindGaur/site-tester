// Sample data for the audit demo at /audit-demo. Nothing here is real.
//
// The figures are copied from a Semrush Site Audit screenshot of
// singkeefoods.co.uk so the layout can be judged against the thing it is modelled
// on — 33 checks failing, split 12 errors / 9 warnings / 12 notices, with the
// first ten errors worded exactly as Semrush words them. The rest are plausible
// rather than observed, because the screenshot only showed the top of the list.
//
// Two details of Semrush's model are reproduced deliberately, because the layout
// only makes sense with them:
//
//   - A check belongs to several areas at once, so the category chips add up to
//     more than the total. "22 issues with duplicate title tags" is filed under
//     both Meta tags and AI Search, and is one row either way.
//   - Checks that passed are still checks. They are what the "With issues"
//     filter is filtering, so removing that chip has to reveal something — see
//     the `count: 0` entries at the bottom.
//
// Counts are computed from this list at render time rather than stored, so
// hiding a row with the eye button moves every chip's number with it.

export type Severity = 'error' | 'warning' | 'notice';

export interface AuditIssue {
  id: string;
  severity: Severity;
  /** The bold, clickable half of the row — "274 internal links". */
  link: string;
  /** The plain half that follows it — "are broken". Empty when the link says it all. */
  tail: string;
  /** Every area this check is filed under. See the note above about the sums. */
  categories: string[];
  /** Issues found. Zero means the check ran and passed. */
  count: number;
  /** How many of `count` were not in the previous crawl. */
  newCount: number;
  /** What the "How to fix" link would open. */
  fix: string;
  /** One point per crawl, oldest first. The sparkline draws the last seven. */
  trend: number[];
}

/** The order the chips are drawn in. The first four are shown; the rest sit
 *  behind the ••• overflow, which is how Semrush handles a row that would
 *  otherwise wrap. */
export const CATEGORIES = [
  'AI Search',
  'Crawlability',
  'Content',
  'Meta tags',
  'Performance',
  'Internal Linking',
  'HTTPS',
] as const;

/** How many category chips fit before the ••• button. */
export const VISIBLE_CATEGORIES = 4;

export const SEVERITY_LABEL: Record<Severity, string> = {
  error: 'Errors',
  warning: 'Warnings',
  notice: 'Notices',
};

export const SEVERITY_ORDER: Severity[] = ['error', 'warning', 'notice'];

export const ISSUES: AuditIssue[] = [
  /* ---------------- Errors (12) ---------------- */
  {
    id: 'broken-internal-links',
    severity: 'error',
    link: '274 internal links',
    tail: 'are broken',
    categories: ['Crawlability', 'Internal Linking'],
    count: 274,
    newCount: 7,
    fix: 'Point each link at a live URL, or remove it. A broken internal link wastes crawl budget and strands the page it should have passed authority to.',
    trend: [301, 288, 290, 277, 268, 267, 274],
  },
  {
    id: 'hreflang-conflicts',
    severity: 'error',
    link: '82 hreflang conflicts',
    tail: 'within page source code',
    categories: ['Crawlability'],
    count: 82,
    newCount: 0,
    fix: 'Each hreflang set must agree with itself: every page in the set names every other one, and each names itself. Conflicting tags are ignored wholesale.',
    trend: [82, 82, 82, 82, 82, 82, 82],
  },
  {
    id: 'redirect-chains',
    severity: 'error',
    link: '40 redirect chains and loops',
    tail: '',
    categories: ['Crawlability'],
    count: 40,
    newCount: 40,
    fix: 'Rewrite each chain so the first URL redirects straight to the final one. Loops never resolve and the page is lost entirely.',
    trend: [0, 0, 0, 0, 0, 0, 40],
  },
  {
    id: 'duplicate-titles',
    severity: 'error',
    link: '22 issues',
    tail: 'with duplicate title tags',
    categories: ['Meta tags', 'AI Search'],
    count: 22,
    newCount: 20,
    fix: 'Give every page a title that describes only that page. Duplicates make search engines pick one of the set and drop the rest.',
    trend: [26, 24, 25, 23, 22, 2, 22],
  },
  {
    id: 'slow-load',
    severity: 'error',
    link: '22 pages',
    tail: 'have slow load speed',
    categories: ['Performance'],
    count: 22,
    newCount: 22,
    fix: 'Server response time is over one second on these pages. Look at the query behind the page before looking at the front end.',
    trend: [3, 4, 2, 5, 4, 0, 22],
  },
  {
    id: 'duplicate-descriptions',
    severity: 'error',
    link: '18 pages',
    tail: 'have duplicate meta descriptions',
    categories: ['Meta tags', 'AI Search'],
    count: 18,
    newCount: 12,
    fix: 'Write one description per page. A repeated description gives the result snippet nothing specific to show.',
    trend: [21, 20, 22, 19, 18, 6, 18],
  },
  {
    id: 'incorrect-hreflang',
    severity: 'error',
    link: '13 issues',
    tail: 'with incorrect hreflang links',
    categories: ['Crawlability'],
    count: 13,
    newCount: 5,
    fix: 'The language or region code is not valid, or the target returns a redirect. Both make the tag a no-op.',
    trend: [9, 11, 10, 12, 11, 8, 13],
  },
  {
    id: 'status-4xx',
    severity: 'error',
    link: '10 pages',
    tail: 'returned 4XX status code',
    categories: ['Crawlability'],
    count: 10,
    newCount: 4,
    fix: 'Restore the page or redirect it to the nearest live equivalent. Leaving a 404 in place is fine only if nothing links to it.',
    trend: [12, 11, 9, 8, 7, 6, 10],
  },
  {
    id: 'duplicate-content',
    severity: 'error',
    link: '10 pages',
    tail: 'have duplicate content issues',
    categories: ['Content', 'AI Search'],
    count: 10,
    newCount: 10,
    fix: 'Set a canonical URL on the copies, or make the content differ. Near-identical pages compete with each other.',
    trend: [0, 0, 0, 0, 0, 0, 10],
  },
  {
    id: 'sitemap-incorrect',
    severity: 'error',
    link: '8 incorrect pages',
    tail: 'found in sitemap.xml',
    categories: ['Crawlability'],
    count: 8,
    newCount: 4,
    fix: 'The sitemap lists URLs that redirect, 404 or are blocked by robots.txt. A sitemap is a list of pages you want indexed as they are.',
    trend: [6, 5, 7, 6, 4, 4, 8],
  },
  {
    id: 'not-crawled',
    severity: 'error',
    link: '5 pages',
    tail: 'could not be crawled',
    categories: ['Crawlability'],
    count: 5,
    newCount: 1,
    fix: 'DNS lookup or the connection itself failed. Nothing else on these pages could be checked.',
    trend: [2, 3, 3, 4, 4, 4, 5],
  },
  {
    id: 'broken-images',
    severity: 'error',
    link: '2 internal images',
    tail: 'are broken',
    categories: ['Content', 'Crawlability'],
    count: 2,
    newCount: 0,
    fix: 'The file is missing at the path the page asks for. Usually a move that left the markup behind.',
    trend: [4, 3, 3, 2, 2, 2, 2],
  },

  /* ---------------- Warnings (9) ---------------- */
  {
    id: 'missing-alt',
    severity: 'warning',
    link: '1,204 images',
    tail: 'do not have alt attributes',
    categories: ['Content', 'AI Search'],
    count: 1204,
    newCount: 96,
    fix: 'Describe what the image shows. Decorative images take an empty alt rather than no alt at all.',
    trend: [1402, 1361, 1298, 1240, 1198, 1108, 1204],
  },
  {
    id: 'low-text-ratio',
    severity: 'warning',
    link: '486 pages',
    tail: 'have low text to HTML ratio',
    categories: ['Content'],
    count: 486,
    newCount: 51,
    fix: 'Far more markup than copy. Usually inline styles or scripts that belong in their own file.',
    trend: [502, 497, 488, 471, 466, 435, 486],
  },
  {
    id: 'https-to-http',
    severity: 'warning',
    link: '212 links on HTTPS pages',
    tail: 'lead to HTTP page',
    categories: ['HTTPS'],
    count: 212,
    newCount: 8,
    fix: 'Update the href to https. A secure page linking out over plain HTTP drops the protection at the click.',
    trend: [244, 238, 231, 226, 219, 204, 212],
  },
  {
    id: 'missing-descriptions',
    severity: 'warning',
    link: '97 pages',
    tail: 'do not have meta descriptions',
    categories: ['Meta tags'],
    count: 97,
    newCount: 12,
    fix: 'Without one the search engine writes its own from the page body, and it rarely picks the sentence you would.',
    trend: [121, 118, 109, 104, 99, 85, 97],
  },
  {
    id: 'long-titles',
    severity: 'warning',
    link: '64 pages',
    tail: 'have too much text within the title tags',
    categories: ['Meta tags'],
    count: 64,
    newCount: 6,
    fix: 'Over 60 characters and the end is cut off in results. Put what matters first.',
    trend: [71, 69, 68, 66, 62, 58, 64],
  },
  {
    id: 'low-word-count',
    severity: 'warning',
    link: '41 pages',
    tail: 'have a low word count',
    categories: ['Content'],
    count: 41,
    newCount: 3,
    fix: 'Under 200 words. Thin pages rarely rank, and a set of them dilutes the ones that would.',
    trend: [38, 39, 37, 40, 39, 38, 41],
  },
  {
    id: 'nofollow-internal',
    severity: 'warning',
    link: '33 outgoing internal links',
    tail: 'contain nofollow attributes',
    categories: ['Internal Linking'],
    count: 33,
    newCount: 2,
    fix: 'Nofollow on your own pages stops authority passing between them. It is almost never what was intended.',
    trend: [31, 31, 32, 32, 31, 31, 33],
  },
  {
    id: 'too-many-links',
    severity: 'warning',
    link: '18 pages',
    tail: 'have too many on-page links',
    categories: ['Internal Linking', 'Crawlability'],
    count: 18,
    newCount: 1,
    fix: 'Over 3,000 links on one page. Each one gets a smaller share, and the crawler may not reach them all.',
    trend: [17, 17, 18, 18, 17, 17, 18],
  },
  {
    id: 'missing-h1',
    severity: 'warning',
    link: '6 pages',
    tail: 'do not have an h1 heading',
    categories: ['Meta tags', 'AI Search'],
    count: 6,
    newCount: 0,
    fix: 'The h1 is what tells a reader and a crawler what the page is about before anything else loads.',
    trend: [9, 8, 8, 7, 6, 6, 6],
  },

  /* ---------------- Notices (12) ---------------- */
  {
    id: 'underscore-urls',
    severity: 'notice',
    link: '3,918 URLs',
    tail: 'with an underscore character',
    categories: ['Crawlability'],
    count: 3918,
    newCount: 214,
    fix: 'Hyphens separate words in a URL; underscores join them. Worth fixing on new URLs, not worth a mass redirect.',
    trend: [3612, 3655, 3702, 3744, 3781, 3704, 3918],
  },
  {
    id: 'blocked-crawling',
    severity: 'notice',
    link: '1,102 pages',
    tail: 'are blocked from crawling',
    categories: ['Crawlability'],
    count: 1102,
    newCount: 0,
    fix: 'Blocked by robots.txt or a noindex tag. Check the list is what you meant to block.',
    trend: [1102, 1102, 1102, 1102, 1102, 1102, 1102],
  },
  {
    id: 'nofollow-external',
    severity: 'notice',
    link: '874 outgoing external links',
    tail: 'contain nofollow attributes',
    categories: ['Internal Linking', 'Crawlability'],
    count: 874,
    newCount: 19,
    fix: 'Expected on user-submitted and paid links. Worth a look if it is on editorial links too.',
    trend: [841, 848, 852, 859, 863, 855, 874],
  },
  {
    id: 'deep-pages',
    severity: 'notice',
    link: '312 pages',
    tail: 'need more than 3 clicks to be reached',
    categories: ['Crawlability'],
    count: 312,
    newCount: 27,
    fix: 'Depth is a ranking signal in itself. Link the important ones from a category page or the footer.',
    trend: [287, 291, 298, 301, 305, 285, 312],
  },
  {
    id: 'one-incoming-link',
    severity: 'notice',
    link: '208 pages',
    tail: 'have only one incoming internal link',
    categories: ['Internal Linking', 'Crawlability'],
    count: 208,
    newCount: 14,
    fix: 'A single link in is fragile — remove it and the page is orphaned.',
    trend: [194, 198, 201, 199, 203, 194, 208],
  },
  {
    id: 'short-titles',
    severity: 'notice',
    link: '96 pages',
    tail: 'do not have enough text within the title tags',
    categories: ['Meta tags'],
    count: 96,
    newCount: 5,
    fix: 'Under 10 characters is rarely enough to describe the page or to match a query.',
    trend: [91, 92, 94, 93, 95, 91, 96],
  },
  {
    id: 'no-anchor-text',
    severity: 'notice',
    link: '74 links',
    tail: 'have no anchor text',
    categories: ['Internal Linking', 'Crawlability'],
    count: 74,
    newCount: 3,
    fix: 'Usually an image or an icon wrapped in a link. Add a title attribute or alt text so the link says something.',
    trend: [70, 71, 72, 71, 73, 71, 74],
  },
  {
    id: 'duplicate-h1-title',
    severity: 'notice',
    link: '52 pages',
    tail: 'have duplicate h1 and title tags',
    categories: ['Meta tags'],
    count: 52,
    newCount: 0,
    fix: 'Not harmful, but a wasted slot — two chances to describe the page, spent on the same words.',
    trend: [52, 52, 52, 52, 52, 52, 52],
  },
  {
    id: 'orphaned-sitemap',
    severity: 'notice',
    link: '43 orphaned pages',
    tail: 'found in sitemaps',
    categories: ['Crawlability'],
    count: 43,
    newCount: 6,
    fix: 'Listed in the sitemap but linked from nowhere on the site. Either link them or drop them from the sitemap.',
    trend: [37, 38, 40, 39, 41, 37, 43],
  },
  {
    id: 'temporary-redirect',
    severity: 'notice',
    link: '31 pages',
    tail: 'have a temporary redirect',
    categories: ['Crawlability'],
    count: 31,
    newCount: 2,
    fix: 'A 302 tells search engines to keep the old URL. If the move is permanent, make it a 301.',
    trend: [29, 30, 30, 29, 31, 29, 31],
  },
  {
    id: 'uncompressed',
    severity: 'notice',
    link: '22 issues',
    tail: 'with uncompressed pages',
    categories: ['Performance'],
    count: 22,
    newCount: 0,
    fix: 'Switch on gzip or brotli at the server. It is the cheapest speed win available.',
    trend: [22, 22, 22, 22, 22, 22, 22],
  },
  {
    id: 'weak-encryption',
    severity: 'notice',
    link: '11 subdomains',
    tail: 'do not support secure encryption algorithms',
    categories: ['HTTPS'],
    count: 11,
    newCount: 0,
    fix: 'Old cipher suites are still enabled. Turn off anything below TLS 1.2.',
    trend: [11, 11, 11, 11, 11, 11, 11],
  },

  /* ---------------- Checks that passed ----------------
     Only reachable with the "With issues" chip removed. Without these the ✕ on
     that chip would appear to do nothing, which is exactly the bug it is here
     to prevent. */
  {
    id: 'canonical-broken',
    severity: 'error',
    link: 'Pages with a broken canonical URL',
    tail: '',
    categories: ['Crawlability'],
    count: 0,
    newCount: 0,
    fix: 'Every canonical resolves to a live page.',
    trend: [2, 1, 1, 0, 0, 0, 0],
  },
  {
    id: 'www-resolve',
    severity: 'error',
    link: 'Issues with www resolve',
    tail: '',
    categories: ['Crawlability'],
    count: 0,
    newCount: 0,
    fix: 'The www and non-www hosts resolve to one another correctly.',
    trend: [0, 0, 0, 0, 0, 0, 0],
  },
  {
    id: 'mixed-content',
    severity: 'warning',
    link: 'Pages with mixed content',
    tail: '',
    categories: ['HTTPS'],
    count: 0,
    newCount: 0,
    fix: 'No secure page loads an asset over plain HTTP.',
    trend: [14, 9, 4, 1, 0, 0, 0],
  },
  {
    id: 'viewport-missing',
    severity: 'warning',
    link: 'Pages without a viewport tag',
    tail: '',
    categories: ['Performance'],
    count: 0,
    newCount: 0,
    fix: 'Every page declares a viewport.',
    trend: [0, 0, 0, 0, 0, 0, 0],
  },
  {
    id: 'robots-missing',
    severity: 'notice',
    link: 'Issues with robots.txt',
    tail: '',
    categories: ['Crawlability'],
    count: 0,
    newCount: 0,
    fix: 'robots.txt is present and parses cleanly.',
    trend: [1, 0, 0, 0, 0, 0, 0],
  },
  {
    id: 'structured-data',
    severity: 'notice',
    link: 'Pages with invalid structured data',
    tail: '',
    categories: ['AI Search', 'Content'],
    count: 0,
    newCount: 0,
    fix: 'All JSON-LD blocks validate against their declared type.',
    trend: [6, 3, 1, 0, 0, 0, 0],
  },
];

/** The crawl these figures came from, for the line above the tabs. */
export const CRAWL = {
  domain: 'singkeefoods.co.uk',
  updated: 'Fri, Sep 18, 2026',
  device: 'Mobile',
  javascript: 'Disabled',
  crawled: 13819,
  limit: 20000,
  previousVersion: 11,
};
