// Shapes of the API responses this frontend consumes. Mirrors what server.js
// hands out — SQLite rows keep their snake_case column names, and anything the
// server assembles by hand keeps its camelCase.

/* ---------------- Auth & users ---------------- */

export type Role = 'user' | 'superadmin';

export interface PublicUser {
  id: number;
  username: string;
  role: Role;
}

export interface AuthStatus {
  user: PublicUser | null;
  needsSetup: boolean;
  /**
   * Feature keys a super admin has switched off for everyone — see
   * lib/features.js and the `hideable` items in components/shell/nav.ts. Sent
   * with the session rather than from an endpoint of its own, because the
   * sidebar is built from this reply and a second round trip would mean drawing
   * items only to drop some of them a moment later. Empty for a signed-out
   * caller, and absent from an older server, so read it defensively.
   */
  hiddenMenu?: string[];
  /**
   * The grantable areas this account holds, already filled in as every one of
   * them for a super admin — see permissionsFor() in lib/features.js, so the
   * sidebar never has to special-case the role. Absent from an older server;
   * read as "nothing granted", which is the safe way round.
   */
  permissions?: string[];
}

export interface UserRow {
  id: number;
  username: string;
  /** What this account signs in with, and where its reset link is sent. */
  email: string;
  role: Role;
  is_active: number;
  created_at: string;
  last_login_at: string | null;
  /**
   * The areas this account was *given*, as stored. Kept for a super admin too,
   * who holds everything regardless — so a demotion returns them to this list
   * rather than to nothing.
   */
  permissions: string[];
}

export interface UsersResponse {
  users: UserRow[];
  me: number;
  isSuperAdmin: boolean;
  /** Which areas the picker may offer, in sidebar order. */
  grantable: string[];
  /** Switched off install-wide, so a grant for one of these does nothing yet. */
  hiddenMenu: string[];
}

/** The editable half of Settings. Strings throughout — it is a form. */
export interface MailSettings {
  host: string;
  port: string;
  /** '1' on, '0' off, '' decide from the port. */
  secure: string;
  user: string;
  from: string;
  appUrl: string;
}

/** Which settings the environment has taken out of the panel's hands. */
export type MailField = keyof MailSettings | 'pass';

/**
 * Everything the Settings panel draws. Super admin only — it names the sending
 * address and the app's own public URL, and it is where the route back into a
 * locked-out account is configured.
 */
export interface MailStatus {
  /** A server name is saved. Says nothing about whether sending works — see lastResult. */
  configured: boolean;
  /** The last real send with the current settings, or null when there has not been one. */
  lastResult: { ok: boolean; at: string; error: string } | null;
  settings: MailSettings;
  /** Whether an SMTP password is stored. The value itself is never sent back. */
  passwordSet: boolean;
  /** Who reset email would come from, resolved, or null when unconfigured. */
  effectiveFrom: string | null;
  /** What reset links are built from — configuration, never the request's Host. */
  effectiveAppUrl: string;
  /** Fields pinned by an environment variable, so the form must not offer them. */
  pinned: MailField[];
  /** Anything misconfigured, in words meant to be shown. */
  warnings: string[];
  /** On a save: fields that were refused because the environment pins them. */
  refused?: MailField[];
}

/** One address and port dialled by the server's connection check. */
export interface MailProbe {
  address: string;
  family: 4 | 6;
  port: number;
  outcome: 'answered' | 'silent' | 'unexpected' | 'timeout' | 'refused' | 'unreachable' | 'tls-failed' | 'error';
  ms: number;
  detail: string;
}

/** What the server saw when it dialled the saved mail server. */
export interface MailDiagnosis {
  host: string;
  port: number;
  railway: boolean;
  resolved: { ipv4: string[]; ipv6: string[]; error: string };
  probes: MailProbe[];
  verdict: { ok: boolean; headline: string; detail: string };
  ms: number;
}

/* ---------------- Evidence ---------------- */

export interface EvidenceStep {
  action: string;
  result?: string;
  ok?: boolean | null;
}

export interface EvidenceFinding {
  status?: string;
  label?: string;
  where?: string;
  detail?: string;
  url?: string;
}

export interface EvidenceHtmlBlock {
  label: string;
  path?: string;
  code: string;
}

export interface EvidenceNetworkRow {
  status: string | number;
  method: string;
  url: string;
  body?: string;
}

export interface Evidence {
  fix?: string;
  url?: string;
  steps?: EvidenceStep[];
  findings?: EvidenceFinding[];
  findingsLabel?: string;
  html?: EvidenceHtmlBlock[];
  network?: EvidenceNetworkRow[];
  shot?: string | null;
  hasShot?: boolean;
  pinpoint?: boolean;
}

/** Anything that can carry an evidence accordion: a test result or an issue. */
export interface EvidenceCarrier {
  key?: string;
  status?: string;
  evidence?: Evidence | null;
  slot?: number | null;
  shotKind?: 'tests' | 'pages' | 'design';
}

/* ---------------- Runs ----------------
   This section was the live single-run tester's SSE payloads: PerfResource,
   PagePerf, PageResult, FuncResult and the RunResults envelope that held them.
   That page is gone, and with it the only code that read those shapes — the
   backoffice reads a stored run through its own endpoints (RunTestsResponse,
   ChangesResponse) rather than the raw crawl output.

   What is left is what is still consumed: the mode a site runs in, the summary
   the Compare page reports against, and the log lines the backoffice streams
   while a run is in flight. */

export type RunMode = 'full' | 'functionality' | 'seo' | 'page' | 'links' | 'single';

/** What a *site* may be set to — narrower than RunMode, mirroring SITE_MODES in
 *  lib/tester.js. `single` belongs to Manual QA (/compare) and `links` is gone as
 *  a setting, but both stay in RunMode above because stored runs still carry
 *  them and the backoffice reads those runs back. */
export type SiteMode = 'full' | 'functionality' | 'seo' | 'page';

export interface RunSummary {
  overall: string;
  pagesChecked: number;
  failedPages: number;
  slowPages: number;
  avgLoadMs: number;
  brokenImages: number;
  jsErrors: number;
  funcPass: number;
  funcFail: number;
  funcSkip: number;
}

export type LogLevel = 'ok' | 'error' | 'warn' | 'info';

export interface LogLine {
  level: LogLevel;
  msg: string;
}

/* ---------------- Sites & runs ---------------- */

export type Schedule = 'off' | 'hourly' | 'daily' | 'weekly';
export type NotifyMode = 'off' | 'new' | 'always';

export interface Site {
  id: number;
  name: string;
  url: string;
  enabled: number;
  mode: SiteMode | null;
  single_page: number;
  max_pages: number;
  /** How many crawl pages load at once, 1–8. Absent on a row from an older API. */
  crawl_tabs?: number;
  check_external: number;
  check_a11y: number;
  check_seo: number;
  check_ssl: number;
  check_mobile: number;
  /** Figma share link for `page` mode; null when no design is attached. */
  figma_url: string | null;
  schedule: Schedule;
  schedule_hour: number;
  schedule_dow: number;
  notify: NotifyMode | null;
  gsheet_id: string | null;
  last_run_id: number | null;
  last_status: string | null;
  last_overall: string | null;
  last_version: string | null;
  last_started_at: string | null;
  last_triggered_by: string | null;
  last_issue_count: number | null;
  last_fixed_issues: number | null;
  last_new_issues: number | null;
  last_error: string | null;
  /** 1 when the last run was Design Match and compared nothing against its design. */
  last_design_skipped?: number | null;
}

export interface RunnerRunning {
  runId: number;
  siteId: number;
  name: string;
  version: string | null;
  phase: string | null;
  pagesDone: number;
  startedAt: string;
  trigger: string;
  log: LogLine[];
}

export interface RunnerState {
  running: RunnerRunning | null;
  queued: { siteId: number; name: string }[];
}

export interface SitesResponse {
  sites: Site[];
  state: RunnerState;
}

export interface RunRow {
  id: number;
  site_id: number;
  version: string | null;
  started_at: string;
  status: 'running' | 'done' | 'error';
  overall: string | null;
  trigger: string;
  triggered_by: string | null;
  issue_count: number | null;
  new_issues: number | null;
  fixed_issues: number | null;
  ongoing_issues: number | null;
  manual_pass: number;
  manual_fail: number;
  manual_skip: number;
  has_results: number;
  /** 1 when this RUN was a Design Match run — asked of the run's own recorded
   *  checks, not of the site's current mode, which may have changed since. */
  is_design_match: number | null;
  /** 1 when this Design Match run compared nothing against its design. */
  design_skipped?: number | null;
  gsheet_url: string | null;
  error: string | null;
}

export interface TrendRun {
  version: string | null;
  issue_count: number | null;
  new_issues: number | null;
  fixed_issues: number | null;
  avg_load_ms: number | null;
  a11y_issues: number | null;
  seo_issues: number | null;
  lcp_ms: number | null;
  ssl_days_left: number | null;
}

/* ---------------- Issues & test results ---------------- */

export interface Issue extends EvidenceCarrier {
  key: string;
  type: string;
  url?: string;
  desc?: string;
  detail?: string;
}

export interface TestItem extends EvidenceCarrier {
  name: string;
  status: 'pass' | 'fail' | 'skip';
  detail?: string;
  manual?: boolean;
}

export interface ChangesResponse {
  version: string | null;
  previousVersion: string | null;
  added: Issue[];
  fixed: Issue[];
  ongoing: Issue[];
  tests: { available: boolean; items: TestItem[]; counts: { pass: number; fail: number; skip: number } };
  note?: string;
}

/* The SEO tab's grouped view — /api/runs/:id/seo. One row per check rather than
   one per page, because a rule failing on ninety pages is one thing to fix.
   Severities and copy come from lib/seorules.js; the pages inside a rule are
   ordinary issues and carry the same evidence accordion as anywhere else. */

export type SeoSeverity = 'critical' | 'warning' | 'notice';

export interface SeoPage extends Issue {
  state: 'new' | 'open';
  /** The page's HTTP status, or null once the payload was pruned. Deliberately
      not `status` — an Issue already has one, and it means pass/fail. */
  httpStatus: number | null;
  /** Everything wrong with this page, not only this check. */
  issueCount: number;
}

/** What one finding of a check counts — see UNITS in lib/seorules.js. Most
 *  checks fire once per page; a broken image is keyed per image and a broken
 *  link per dead address, and a column headed "pages" would misreport both. */
export interface CheckUnit {
  one: string;
  many: string;
  /** Heading for the drill-down's first column: the page, or the dead link. */
  column: string;
  /** Whether each finding's `url` is a page of this site. False for a broken
   *  external link, whose URL is on somebody else's server. */
  perPage: boolean;
}

export interface SeoRule {
  id: string;
  headline: string;
  severity: SeoSeverity;
  category: string;
  why: string;
  /** What this costs the site, in a few words — the Impact column. Empty for an
   *  unclassified rule, which the catalogue has no consequence written for. */
  impact: string;
  fix: string;
  /** Fuller guidance than `fix` has room for — axe's page for an accessibility
   *  rule, React's for a numbered React error. Absent on SEO checks. */
  fixUrl?: string;
  unclassified: boolean;
  unit: CheckUnit;
  /** Findings in this group, counted in `unit`. */
  count: number;
  /** Distinct pages they sit on, or null where the findings are not pages. */
  pageCount: number | null;
  newCount: number;
  fixedCount: number;
  trend: { version: string | null; count: number }[];
  pages: SeoPage[];
}

/** The crawl's roll call — /api/runs/:id/pages. Every page the crawler visited,
 *  including the ones it found nothing wrong with, which appear in no other
 *  view in this app. */
export interface CrawledPage {
  url: string;
  title: string;
  status: number | null;
  ok: boolean;
  /** Set when the page could not be fetched at all; `status` is null then. */
  error: string | null;
  loadMs: number | null;
  /** Every issue on this page, not only SEO ones. */
  issueCount: number;
  /** Audit issues only — what the site-audit tab lists (SEO, broken images,
   *  broken links). A page whose only fault is a slow load is 0 here and 1 in
   *  `issueCount`. */
  auditIssueCount: number;
  /** Crawled pages that link here. Uncrawled URLs are not counted. */
  incomingInternalLinks: number;
  outgoingInternalLinks: number;
  /** Clicks from the entry page, over the links the crawl recorded. 0 is the
   *  entry page itself; `null` means the crawl's link graph never reached it,
   *  which is unknown rather than zero. Measured inside the crawled set, so a
   *  crawl stopped at its page cap can read a page one click too deep. */
  depth: number | null;
  images: number | null;
  lcp: number | null;
  /** Null when the page was not SEO-audited — which is not the same as a page
   *  whose title is missing, and Statistics has to tell the two apart. */
  meta: {
    titleLength: number;
    descriptionLength: number;
    h1Count: number | null;
    hasCanonical: boolean;
    openGraph: boolean;
    twitterCard: boolean;
    jsonLd: number;
  } | null;
}

export interface CrawledPagesResponse {
  version: string | null;
  /** False once the stored crawl has been pruned — then `pages` is empty
   *  because the payload is gone, not because nothing was crawled. */
  resultsAvailable: boolean;
  pagesCrawled: number | null;
  pages: CrawledPage[];
}

/** One issue named in a recheck's answer. `name` is the check's short name for
 *  an SEO rule and the issue type otherwise, so a list of these reads without
 *  the catalogue. */
export interface RecheckedIssue {
  key: string;
  type: string;
  name: string;
  detail: string;
  /** Why a check could not be compared, on `notRechecked` only. `site-wide`
   *  needs the other pages; `timing` is a stopwatch reading, and one cold visit
   *  is not comparable with a page measured inside a warm crawl. */
  reason: 'site-wide' | 'timing' | null;
}

/** What one page looked like just now, against what the run recorded —
 *  POST /api/runs/:id/page/recheck.
 *
 *  The four lists are a classification, not a diff. `notRechecked` is the one
 *  that matters: checks like duplicate titles or orphan pages are statements
 *  about the rest of the site, a single visit cannot re-run them, and they are
 *  reported as unverified rather than folded into `fixed`. */
export interface PageRecheck {
  url: string;
  checkedAt: string;
  /** Always false. The run, its issues and its version are never rewritten —
   *  this is a report, and the field says so out loud. */
  stored: boolean;
  /** Which audits the run itself ran on this page, and so which ones ran again.
   *  A site with SEO checks switched on since would otherwise return findings
   *  the stored version never looked for. */
  audited: { seo: boolean; accessibility: boolean };
  was: {
    status: number | null;
    ok: boolean;
    error: string | null;
    loadMs: number | null;
    issueCount: number;
    auditIssueCount: number;
  };
  now: { status: number | null; ok: boolean; error: string | null; loadMs: number | null };
  /** Raised by the run, gone now — the only list that claims anything. */
  fixed: RecheckedIssue[];
  stillOpen: RecheckedIssue[];
  /** Needs the rest of the site to mean anything. Neither confirmed nor cleared. */
  notRechecked: RecheckedIssue[];
  appeared: RecheckedIssue[];
}

export interface SeoFixedRule {
  id: string;
  headline: string;
  severity: SeoSeverity;
  category: string;
  unit: CheckUnit;
  count: number;
}

/** A ClickUp task this app filed. `url` is null only if ClickUp accepted the
 *  task without saying where it went, which it should not do. */
export interface ClickupTask {
  id: string;
  url: string | null;
  /** True when the click found an existing task rather than making one. The
   *  distinction matters to the toast, not to the row. */
  alreadySent?: boolean;
  /** Set when the task was filed but its spreadsheet was not attached. Not an
   *  error — the send worked — but the person who clicked should hear it here
   *  rather than discover it in ClickUp. */
  sheetError?: string | null;
}

/** Administration → Settings. The token itself is never sent back — only whether
 *  one is set, and whether it can be changed here or is pinned by the
 *  environment. The list id is not a secret and is returned in full. */
export interface ClickupState {
  tokenConfigured: boolean;
  tokenEditable: boolean;
  listId: string | null;
  listEditable: boolean;
}

/** Which grouped tab a response is for. The site audit is `seo`; the other
 *  three are the Failed pages, JS errors and Accessibility tabs, which use the
 *  same table fed from lib/rulegroups/. */
export type GroupKey = 'seo' | 'failed' | 'js' | 'a11y';

export interface SeoResponse {
  /** Absent from an API that predates the grouped tabs, which only ever served `seo`. */
  group?: GroupKey;
  version: string | null;
  previousVersion: string | null;
  /** The pages the counts are measured against. The crawl, except on the
   *  Accessibility tab, where it is the pages axe checked — see `pagesScope`. */
  pagesCrawled: number | null;
  /** `checked` when `pagesCrawled` is the pages a check looked at rather than
   *  the whole crawl. Absent means crawled. */
  pagesScope?: 'checked';
  /** A caveat the tab must state above the table, e.g. that accessibility was
   *  only checked on the first few pages. */
  note?: string;
  resultsAvailable: boolean;
  counts: {
    critical: number;
    warning: number;
    notice: number;
    /** Checks failing, not pages — the page counts live on each rule. */
    rules: number;
    issues: number;
    pages: number;
    fixed: number;
  };
  categories: string[];
  rules: SeoRule[];
  fixed: SeoFixedRule[];
  /** What the Send to ClickUp button on each row needs. `sent` is keyed by rule
   *  id and covers the whole site rather than this run — a check filed from an
   *  earlier version is still filed when you open a later one.
   *
   *  Optional because a browser on the new page can be talking to an API that
   *  has not restarted yet, and the tab must still render. */
  clickup?: {
    configured: boolean;
    sent: Record<string, ClickupTask>;
  };
  /** The SEO tab's own header line. Deliberately no device or JS-rendering
   *  flag — neither is recorded per run, so neither can be stated about one. */
  siteUrl: string | null;
  siteName: string | null;
  maxPages: number | null;
  finishedAt: string | null;
  /** With `finishedAt`, how long the crawl took. Null on a run that never
   *  finished — which is not a duration of zero. */
  startedAt: string | null;
  // A 0–100 `health` score and `previousPagesCrawled` (which existed only to
  // compute it fairly) were here. Removed: the score measured the rule set as
  // much as the site — adding eighteen checks moved an unchanged crawl from 65
  // to 36 — and a number that falls because the tool looked harder is not one a
  // client can act on. The severity counts carry the same summary honestly.
  /** This app's own version — the "engine" behind the crawl. */
  engineVersion: string | null;
  /** What the site's hostname resolves to *now*, not at crawl time. Null when
   *  it does not resolve. */
  host: { host: string; address: string; family: number } | null;
}

/* One crawled page and everything found on it — /api/runs/:id/page?url=…, the
   bottom of the SEO drill-down. Not restricted to SEO: somebody looking at a
   page wants to know what is wrong with the page. */

export interface PageIssueGroup {
  key: string;
  /** The check's short name for an SEO rule, otherwise the issue type. */
  name: string;
  type: string;
  severity: SeoSeverity | null;
  category: string;
  why: string;
  fix: string;
  count: number;
  newCount: number;
  items: (Issue & { state: 'new' | 'open' })[];
}

export interface PageSummary {
  loadMs: number | null;
  incomingInternalLinks: number | null;
  outgoingInternalLinks: number;
  outgoingExternalLinks: number;
  images: number | null;
  requests: number | null;
  weightKB: number | null;
  lcp: number | null;
  cls: number | null;
  /** undefined on runs crawled before these were collected — unknown, not absent. */
  canonical?: string | null;
  markup?: { openGraph: boolean; twitterCard: boolean; jsonLd: number } | null;
  metaTitle: string | null;
  metaDescription: string | null;
  h1: string | null;
  h1Count: number | null;
}

export interface PageDetail {
  url: string;
  version: string | null;
  status: number | null;
  ok: boolean | null;
  title: string;
  resultsAvailable: boolean;
  summary: PageSummary | null;
  issueCount: number;
  groups: PageIssueGroup[];
}

export interface ManualResultRow {
  title: string;
  status: 'pass' | 'fail' | 'skip' | 'unmarked';
  note: string;
  markedBy: string | null;
  updatedAt: string | null;
}

export interface DesignFinding {
  index: number;
  section: string;
  sentences: string[];
  hasShot: boolean;
}

export interface DesignFindingsResponse {
  pageUrl: string | null;
  figmaUrl: string | null;
  error: string | null;
  sectionsTotal: number;
  sectionsCompared: number;
  note: string | null;
  findings: DesignFinding[];
}

export interface RunTestsResponse {
  version: string | null;
  mode: string | null;
  resultsAvailable: boolean;
  automated: TestItem[];
  counts: { pass: number; fail: number; skip: number };
  manual: ManualResultRow[];
}

export interface ChecklistItem {
  id: number;
  title: string;
  steps: string | null;
  expected: string | null;
  status: 'pass' | 'fail' | 'skip' | null;
  note: string | null;
  marked_by: string | null;
  updated_at: string | null;
}

export interface ChecklistResponse {
  version: string | null;
  items: ChecklistItem[];
}

/* ---------------- Test cases ---------------- */

export type TestKind = 'auto' | 'manual';

export interface TestCase {
  id: number;
  site_id: number | null;
  site_name?: string;
  kind: TestKind;
  title: string;
  steps: string | null;
  expected: string | null;
  enabled: number;
  rule_type: string | null;
  rule_target: 'all_pages' | 'url' | null;
  rule_mode: 'contains' | 'not_contains' | null;
  rule_value: string | null;
  rule_url: string | null;
  rule_case_sensitive: number;
}

export interface AllTestsResponse {
  builtin: { name: string; group: string; what: string }[];
  pageChecks: { name: string; what: string }[];
  custom: TestCase[];
  library: TestCase[];
}

/** What the add/edit form sends. Field names match server.js readTestCase(). */
export interface TestCaseInput {
  kind: TestKind;
  title: string;
  steps?: string;
  expected?: string;
  ruleMode?: string;
  ruleValue?: string;
  ruleTarget?: string;
  ruleUrl?: string;
  ruleCaseSensitive?: boolean;
}

/* ---------------- Notifications, sheets ---------------- */

export interface NotifySettings {
  configured: boolean;
  webhookHint: string;
  fromEnvironment: boolean;
  dashboardUrl: string;
  modes: NotifyMode[];
  reviewComments: boolean;
}

export interface GSheetsStatus {
  configured: boolean;
  serviceAccount: string | null;
  keyPath: string | null;
  parentFolderId: string | null;
  impersonateUser: string | null;
  shareEmails: string[];
  sites: { id: number; name: string; gsheetId: string }[];
}

/* ---------------- Reviews ---------------- */

export type ReviewStatus = 'open' | 'paused' | 'closed';
export type ReviewState = ReviewStatus | 'expired';

export interface ReviewDevice {
  key: string;
  label: string;
  width: number;
  /**
   * The width is a floor rather than a column: browsing hands the frame the
   * whole window and lets the site lay itself out to it. Absent on the narrow
   * widths, which are shown at exactly the size they stand for.
   */
  fluid?: boolean;
}

/**
 * One page of a review captured at one width — the surface comments on that
 * page are pinned to.
 *
 * A review is a whole site: the reviewer browses it, switches to commenting
 * wherever they got to, and that page is captured on demand. So this is keyed
 * by path as well as by width, and absent until somebody asks.
 */
export interface ReviewCapture {
  /** Path and query of the page, as in `/sofas?page=2`. */
  path: string;
  device: string;
  /**
   * There is an image and a height, so it can be commented on. A capture taken
   * before images were stored has a height but no image, and is not ready.
   */
  ready: boolean;
  /** The captured page height. What a pin's Y is an offset into. */
  pageHeight: number | null;
  capturedAt: string | null;
}

export interface ReviewLabel {
  id?: number;
  name: string;
  colour: string;
}

/**
 * Where one piece of feedback has got to. Mirrors COMMENT_STATUSES in
 * lib/reviews.js — the server publishes the list as `statuses` on the review,
 * so this type names the keys and the payload supplies the labels and colours.
 *
 * `resolved` is the only one that means finished; every count of outstanding
 * work is "not that" rather than a list of the other three.
 */
export type ReviewCommentStatus = 'active' | 'in_progress' | 'in_review' | 'resolved';

export interface ReviewCommentStatusOption {
  key: ReviewCommentStatus;
  label: string;
  colour: string;
}

/**
 * What the reviewer was using, summarised by the server. Every part is
 * optional, and the whole thing is null when the browser said nothing useful —
 * so there is never a half-empty line to render.
 */
/**
 * Somebody `@` can name. The id is opaque — a digest the server resolves back
 * to an address — because anyone holding the share link can read this payload
 * and reviewer addresses must not travel in it.
 *
 * `kind` separates the people already commenting on this review from the
 * backoffice accounts, so the picker can say which is which.
 */
export interface ReviewPerson {
  id: string;
  name: string;
  kind: 'user' | 'reviewer';
  /**
   * Whoever is asking. The picker leaves them out: mentioning yourself inserts
   * your own name and mails nobody, so it would be a menu item that does
   * nothing.
   *
   * Only set when the server can tell — a backoffice session, or a reviewer
   * who has proved their address. False otherwise, which is not a claim that
   * you are somebody else, only that nobody knows.
   */
  me?: boolean;
}

/** Who one comment named. Enough to highlight the right words, and no more. */
export interface ReviewMention {
  id: string;
  name: string;
}

export interface ReviewCommentEnv {
  /** "Chrome 152", or null when the user-agent named nothing recognisable. */
  browser: string | null;
  /**
   * "Windows", "macOS", "iOS 17"… Deliberately unnumbered on Windows: 10 and
   * 11 are indistinguishable in a user-agent, so a number would be a guess.
   */
  os: string | null;
  /** The reviewer's own window, as "1613x885". Not the width the page was laid out at. */
  screen: string | null;
}

export interface ReviewRow {
  id: number;
  title: string;
  url: string;
  site_id: number | null;
  site_name: string | null;
  token: string;
  status: ReviewStatus;
  /** Vestigial: the column is still selected, but nothing writes or reads it. */
  revoked: number;
  deadline: string | null;
  capture_mode: 'iframe' | 'shot' | null;
  frame_reason: string | null;
  viewport_w: number;
  page_height: number | null;
  created_at: string;
  created_by: string | null;
  comment_count: number;
  open_count: number;
  reply_count: number;
  last_comment_at: string | null;
  capture_error?: string;
  state: ReviewState;
  shareUrl: string;
}

/**
 * An image a reviewer attached to a comment. Metadata only — the picture itself
 * is fetched from `/api/review/:token/file/:id`, so a review with twenty
 * screenshots on it is still one small payload and each image caches on its own.
 *
 * `width`/`height` are the stored dimensions, after the server's own re-encode
 * (see lib/attachments.js). They are here so a thumbnail can reserve its space
 * before the image arrives, which is what stops the thread jumping as it loads.
 */
export interface ReviewFile {
  id: number;
  mime: string;
  width: number;
  height: number;
  /** The reviewer's own filename, tidied. Shown, never used as a path. */
  name: string;
}

export interface ReviewComment {
  id: number;
  parentId: number | null;
  author: string;
  body: string;
  /** Attached images. Always present, usually empty. */
  files: ReviewFile[];
  /** Who this comment named with `@`. Always present, usually empty. */
  mentions: ReviewMention[];
  label: string | null;
  device: string | null;
  /** The page it was left on. Null on a reply, which belongs to its parent's. */
  path: string | null;
  status: ReviewCommentStatus;
  /**
   * The backoffice username dealing with it, or null for nobody. Readable by
   * anyone holding the link — "somebody has this" is what a client is waiting
   * to know — but only a signed-in user can change it.
   */
  assignee: string | null;
  resolvedBy: string | null;
  /** Browser, OS and window size. Null when nothing could be worked out. */
  env: ReviewCommentEnv | null;
  createdAt: string;
  xPct: number | null;
  yPx: number | null;
  ip?: string;
  /**
   * The reviewer's address. Optional and nullable for two different reasons:
   * the field is absent altogether from what a guest is served — only the
   * backoffice sees it — and null on comments left before it was collected.
   */
  email?: string | null;
  /**
   * Whether that address had been proved when the comment was left. Backoffice
   * only, like `email` and `ip`, and false on every comment written before
   * verification existed or while the switch was off.
   */
  verified?: boolean;
}

export interface ReviewsResponse {
  reviews: ReviewRow[];
  labels: ReviewLabel[];
  devices: ReviewDevice[];
  notify: { configured: boolean; comments: boolean };
  /**
   * The email-verification switch. `available` is false when no mail server is
   * set up, which is when the switch cannot be turned on rather than merely
   * being off — a distinction the panel has to draw, or the control looks
   * broken.
   */
  verify: { available: boolean; enabled: boolean };
}

/** What a guest holding a share token is allowed to see. */
export interface PublicReview {
  title: string;
  url: string;
  status: ReviewState;
  reason?: string | null;
  canComment: boolean;
  // True only when the request carried a backoffice session. Nothing in the
  // bar is gated on it today — see the note in lib/reviews.js.
  canManage: boolean;
  /** The width the review was created at, and so the one it opens at. */
  viewportW: number;
  deadline: string | null;
  /** Every width on offer. What exists for one is in `captures`. */
  devices: ReviewDevice[];
  /**
   * Every page-and-width that has an image to pin on. Grows as reviewers
   * comment on pages they browsed to, up to the server's cap.
   */
  captures: ReviewCapture[];
  /**
   * The site allows framing, so Browse can show it live rather than through the
   * proxy. A fact about the site, answered on the review's own page.
   */
  canBrowse: boolean;
  /**
   * The page the review opens on — not always `/`, since a review can be of a
   * product page.
   */
  entryPath: string;
  /**
   * The page this reviewer last asked the proxy for. Null when they have not
   * browsed — which means "no idea", not "the page they opened on".
   */
  browsedPath?: string | null;
  labels: ReviewLabel[];
  /**
   * The status vocabulary, in the order a comment moves through it. Published
   * rather than compiled in, so the chips and the dropdown are built from the
   * same list the server validates against.
   */
  statuses: ReviewCommentStatusOption[];
  /**
   * Usernames a comment may be handed to. Empty for a guest — the staff roster
   * is not theirs to see — which is also what hides the control, since there
   * would be nothing to pick.
   */
  assignees: string[];
  /**
   * Who `@` offers: everyone already commenting on this review, plus the
   * backoffice accounts. Published to guests as well — unlike `assignees` —
   * so a client can call a specific person into a thread.
   */
  people: ReviewPerson[];
  comments: ReviewComment[];
  /**
   * Where to frame the page for a site that refuses to be framed directly:
   * this server serves it, so the site's own framing headers stop applying.
   */
  proxyUrl: string;
  /**
   * True when the proxy answers on an origin distinct from the app's. Only
   * then may the frame be granted `allow-same-origin` — see lib/proxy.js.
   */
  proxyIsolated: boolean;
  /**
   * The label the whole site is served under — see lib/siteproxy.js. The host
   * is built in the browser as `<proxyKey>.<location.host>`, because only the
   * browser reliably knows the address the reviewer is on.
   */
  proxyKey: string | null;
  /**
   * Where proxy hosts live, from PROXY_BASE. Null means a subdomain of the
   * address the reviewer is already on, which the browser works out itself.
   */
  proxyBase?: string | null;
  /** Scheme for those hosts, when PROXY_BASE named one. */
  proxyProtocol?: string | null;
  /**
   * Whether this reviewer has to prove their address by code before they can
   * comment. One switch for the whole install — see lib/reviewers.js.
   */
  requiresVerification?: boolean;
  /**
   * The address this browser has already proved, resolved from the token it
   * sent. Null for "none" *and* for "the token you sent is no longer good",
   * which are the same thing to the page: ask again.
   */
  verifiedEmail?: string | null;
  /**
   * What the upload box may accept, and how much room this review has left for
   * attached images. Published so the page can refuse a file before spending a
   * reviewer's upload on it — the server enforces the same numbers regardless,
   * because a limit only a client applies is not a limit.
   */
  upload?: ReviewUploadLimits;
  /**
   * The payload shape this API speaks. Compared against the front end's own
   * compiled-in copy, so a rebuilt API served by a stale build says so instead
   * of looking like a broken feature.
   */
  contract?: number;
}

export interface ReviewUploadLimits {
  maxFiles: number;
  /** Per file, before the server re-encodes it. */
  maxBytes: number;
  /**
   * MIME types for the file picker. Wider than what gets stored — everything is
   * re-encoded to PNG or JPEG — so a WebP screenshot is choosable even though
   * no WebP is ever kept.
   */
  accept: string[];
  /** What is left of this review's whole-review budget, in bytes. */
  remainingBytes: number;
}

/* ---------------- Compare ---------------- */

export interface CompareSectionRow {
  index: number;
  /**
   * False when no Figma text matched this section's heading, so nothing was
   * checked. Such a row carries no flags — which reads exactly like a row that
   * passed unless the two are told apart.
   */
  compared: boolean;
  pageLabel: string;
  figmaName: string;
  flags: string[];
  description: string;
}

/**
 * What POST /api/figmatoken answers. A 200 carries the verdict either way —
 * `valid: false` with a `reason` is Figma saying no, which is an answer. Only a
 * non-2xx means we could not reach Figma to ask, and that is not the same news.
 */
export interface FigmaTokenCheck {
  /**
   * true — Figma accepted it. false — there is none, or Figma rejected it.
   * **null — there is one and Figma could not be asked.** That third case is
   * why this is not a boolean: collapsing it into false told people their token
   * was missing whenever Figma hiccuped, and they retyped one that was fine.
   */
  valid: boolean | null;
  handle?: string;
  reason?: string;
  /** Whether the server has a token at all, before Figma is asked about it. */
  configured?: boolean;
  /** Where it came from — "environment" or "file" — for the status line. */
  from?: string | null;
  /** False when FIGMA_TOKEN is set in the environment, which the app cannot replace. */
  editable?: boolean;
}

/**
 * What POST /api/figmaframe answers: the frame's own dimensions, plus the one
 * number a caller should act on. `captureWidth` is already clamped to a real
 * viewport, so the browser and the UI cannot disagree about what an over-wide
 * frame means — the server decides that once, here.
 */
/**
 * The device a Figma *page* previews its prototypes on, straight from the API.
 *
 * Set on the canvas rather than on the frame, so a file can preview one page on
 * a phone and another on nothing at all — which is exactly what a file with a
 * MOBILE and a DESKTOP page does. Null when the page has no device, when the
 * frame is nested too deep to find, or when the lookup failed; the page pane
 * falls back to a plain shell and nothing else notices.
 */
export interface FigmaDevice {
  /** 'PRESET' for a device Figma names, 'CUSTOM' for one drawn to a size. */
  type: string;
  /** e.g. 'APPLE_IPHONE_14_MIDNIGHT'. Absent on a CUSTOM device. */
  presetIdentifier?: string;
  /** The device's screen, which is not always the frame's width. */
  size?: { width: number; height: number };
  rotation?: string;
}

export interface FigmaFrame {
  name: string;
  frameWidth: number;
  frameHeight: number;
  captureWidth: number;
  tooWide: boolean;
  maxWidth: number;
  /** Only the shell around the page pane reads this. */
  device?: FigmaDevice | null;
}

export interface CompareResponse {
  id: string;
  qa: {
    summary: Partial<RunSummary>;
    issueCount: number;
    issues: { type: string; url: string; desc: string }[];
    error: string | null;
  };
  visual: {
    error?: string;
    mismatch?: number;
    /**
     * The same measure over the first screenful, where the page and the frame
     * still line up. On a long page this is the one worth showing: the diff
     * compares each point against the same point, and a built page drifts
     * vertically against the design as it goes — so the whole-page figure
     * largely reports that drift. Measured: a page against a copy of itself
     * shifted 400px scores 46.3% on identical pixels.
     */
    mismatchTop?: number;
    /** How many pixels `mismatchTop` covers. */
    topHeight?: number;
    /** Whether the page is long enough for drift to dominate `mismatch`. */
    longPage?: boolean;
    /** The diff's own normalised width (capped at 2000) — an internal detail. */
    width?: number;
    height?: number;
    /** The viewport the page was captured at. This is the number worth showing. */
    captureWidth?: number;
    /** What the Figma frame said it was, before clamping. */
    frameWidth?: number;
    diffImg?: string;
    sections?: {
      pageCount: number;
      figmaCount: number;
      flagged: number;
      /** Rows that are a comparison rather than a skip. `flagged` is out of this. */
      compared: number;
      /**
       * Whether the Figma frame's children read as a stack of sections. When
       * false, height and gap were not compared against them.
       */
      stacked?: boolean;
      /**
       * The layout's content width, measured the same way on both sides — the
       * container the design repeats down the page, against the built one.
       */
      content?: {
        pageWidth: number;
        figmaWidth: number;
        widthDiff: number;
        pageLeft: number;
        figmaLeft: number;
        leftDiff: number;
        off: boolean;
      } | null;
      rows: CompareSectionRow[];
    } | null;
  };
}

/**
 * A pin left on the Compare pane's page. A review comment — the same row the
 * Visual feedback panel lists — with the width it was placed at, which a review
 * does not publish because a review shows one device at a time and says which.
 * Compare captures at whatever the Figma frame was drawn at, so the width is
 * what says whether a stored pin still describes what is on screen.
 */
export interface CompareComment extends ReviewComment {
  width: number | null;
}

/** The review holding a page's pins, as much of it as the pane needs. */
export interface CompareReviewRef {
  id: number;
  title: string;
  /**
   * The share token. The pane builds image URLs off it — attachments are served
   * from the guest route, which is the route that exists — exactly as the
   * backoffice panel does with the token it is handed.
   */
  token: string;
  shareUrl: string;
}

/**
 * What the Compare pane needs to draw the same composer and thread the review
 * page draws. Everything except `review` and `comments` is answered for a page
 * with no review yet too: the first comment is written before there is one.
 */
export interface CompareCommentsResponse {
  /** Null until the first comment on this page creates it. */
  review: CompareReviewRef | null;
  /** Who `@` offers. */
  people: ReviewPerson[];
  labels: ReviewLabel[];
  assignees: string[];
  statuses: ReviewCommentStatusOption[];
  upload: ReviewUploadLimits;
  /** False on a review that is paused, closed or past its deadline. */
  canComment: boolean;
  /** Why not, in the words to put on screen. Empty while it is open. */
  reason: string;
  /** Top-level pins on this page, each followed by its replies. */
  comments: CompareComment[];
}

export interface CompareCommentSaved {
  review: CompareReviewRef;
  /** Whether this comment is the one that created the review. */
  created: boolean;
  comment: CompareComment;
}
