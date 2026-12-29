'use client';

// The inline controls in a site row. Each one patches the site as soon as it
// changes, exactly as the delegated `change` handlers in public/dashboard.html
// did — the difference is only that the mapping from control to field is now
// written next to the control instead of in a lookup table at the bottom of the
// file.

import { useEffect, useRef, useState } from 'react';
import type { Site } from '@/types';

export const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

// The coverage a site can be set to. Two engine modes are deliberately absent —
// `single`, which Manual QA (/compare) owns, and `links`, which was removed
// because a full crawl already reports every broken link it found and switching
// a site in or out of it falsified the fixed/new counts. See SITE_MODES in
// lib/tester.js for the whole reasoning.
// One list, not two. A second (MODE_LABELS_LONG) held a wordier pair — "Full
// crawl + tests" and "Test functionality only" — because the Mode column in a
// site row is narrow while the menu had room to explain itself. These names are
// short enough for both places, and two lists naming the same two modes
// differently is exactly the drift the rest of this file works to avoid. What a
// mode actually does is MODE_TITLES below, which both controls carry as a title.
export const MODE_LABELS: Record<string, string> = {
  full: 'Full Crawl',
  functionality: 'Functionality Testing',
  seo: 'SEO Testing',
  page: 'Design Match',
};

export const MODE_TITLES: Record<string, string> = {
  full:
    'Crawls the site up to Max pages, then runs all 12 functionality tests — with External links, Accessibility, SEO and SSL. The menu line leaves External links and SSL unnamed; both still run.',
  functionality:
    'No crawl — loads the entry page, then runs all 12 functionality tests and nothing else. Fast.',
  seo:
    'Crawls the site up to Max pages for SEO and link problems, then checks robots.txt and the sitemap. None of the other 11 shop tests.',
  page:
    'Compares this one URL against its Figma design and reports only that — the pixel diff and the per-section and per-text drift, in the run’s Excel. No crawl, no functionality tests, and none of the page’s own SEO, link, image or timing findings. A page that fails to load is still reported.',
};

// Which modes honour Max pages. Functionality Testing visits a single URL, so
// the field would be a lie there.
export const modeCrawls = (mode: string) => mode === 'full' || mode === 'seo';

// Which modes run the built-in suite. A mirror of `checks.func` in
// lib/tester.js the same way modeCrawls above mirrors `crawls`: the engine
// decides, this only lets the menu say so, and the two have to agree. SEO
// Testing runs one test of the twelve and counts as not running the suite —
// which is the engine's own answer, for the reason spelled out there.
export const modeRunsTests = (mode: string) => mode === 'full' || mode === 'functionality';

// The extra check categories. Each is independent and each costs run time,
// which is why they are per-site rather than global.
//
// One list drives both places these appear — the chips in a site row and the
// "What to run" menu in the add-site form — so the two cannot drift. They did:
// the form offered five and the row showed four, which left External links
// settable when adding a site and unreachable ever after.
export const CHECK_TOGGLES = [
  {
    key: 'checkExternal',
    col: 'check_external',
    label: 'External links',
    title:
      'Also HTTP-checks links that point off this site and reports the broken ones, with the pages that link to them. Checked 8 at a time, up to 400.',
  },
  {
    key: 'checkA11y',
    col: 'check_a11y',
    // "A11y" is the numeronym insiders use; it means nothing to a client
    // reading over your shoulder, and it was the only one of the four labels
    // that had to be decoded rather than read.
    label: 'Accessibility',
    title:
      'Accessibility (axe-core, WCAG 2.1 A/AA) on the first 10 pages. Adds roughly a second per page.',
  },
  {
    key: 'checkSeo',
    col: 'check_seo',
    label: 'SEO',
    title:
      'Title, meta description, H1, canonical, image alt text, Open Graph and viewport tags on every page. Very fast.',
  },
  {
    key: 'checkSsl',
    col: 'check_ssl',
    label: 'SSL',
    title: 'HTTPS certificate trust and expiry countdown. Runs once per site.',
  },
  // A fifth entry, Mobile, sat here: a second phone-sized visit to a handful of
  // pages looking for sideways scrolling and viewport faults. It was the most
  // expensive check per page and was not wanted, so no mode switches it on any
  // more — see `checks.mobile` in lib/tester.js, which forces it off whatever a
  // site row or an API caller says. The engine still has the pass; this list is
  // what decides whether anything reaches it.
] as const;

/** The check flags, as the add form and the Mode control pass them around. */
export type Checks = Record<string, boolean>;

/** Every check key, in the order the Mode menu lists them. */
export const CHECK_KEYS = CHECK_TOGGLES.map((c) => c.key);

/**
 * The checks a mode does not actually run, whatever they are set to.
 *
 * `full` is absent, which is what makes it the full audit: it runs all four.
 *
 * `functionality` runs none of them. The mode means the 12 tests and nothing
 * else — it loads one page and never crawls, so three of the four would be
 * reporting on a single URL anyway, and the name would be describing less than
 * the mode did.
 *
 * `seo` keeps External links and SEO. Dead outbound links and internal links
 * pointing at pages that error are both search findings, and the internal ones
 * are only knowable from the crawl's page statuses. Accessibility is a different
 * discipline and SSL was left out deliberately — see the modes table in
 * README.md.
 *
 * `page` runs none of them. Design Match reports one thing — the page against
 * its design — and a page's search findings, links, certificate and
 * accessibility are not what it was asked about. Its own quality findings are
 * off too, through `checks.pageAudit` in lib/tester.js, which is the one switch
 * these four flags could not reach.
 *
 * The engine agrees rather than being told twice: `checks` in lib/tester.js is
 * built from these same flags and every gate in a run reads it, so what a run is
 * recorded as having examined is what it examined.
 */
export const IGNORED_BY_MODE: Record<string, readonly string[]> = {
  functionality: ['checkExternal', 'checkA11y', 'checkSeo', 'checkSsl'],
  seo: ['checkA11y', 'checkSsl'],
  page: ['checkExternal', 'checkA11y', 'checkSeo', 'checkSsl'],
};

export const isIgnored = (mode: string, key: string) =>
  (IGNORED_BY_MODE[mode] || []).includes(key);

/**
 * The checks a coverage mode runs with — the whole of what a mode means, since
 * the mode is now the only control over them. There is no separate tick list in
 * the add form and no chips on a site row; changing the mode is what changes
 * these, wherever it is changed from.
 *
 * Derived from what the engine will actually honour rather than listed by hand,
 * so the two cannot disagree: a mode never carries a flag for work it drops.
 */
export function checksForMode(mode: string): Checks {
  return Object.fromEntries(CHECK_KEYS.map((k) => [k, !isIgnored(mode, k)]));
}

/**
 * Checks a mode runs but does not name in its menu line.
 *
 * **Display only.** IGNORED_BY_MODE above decides what a run actually does; this
 * decides what the line bothers to say about it. A key listed here still runs,
 * is still stored on the site row, and still appears in MODE_TITLES — which is
 * the control's tooltip, and therefore where the complete account has to stay
 * correct, because the line deliberately is not one.
 *
 * Full Crawl is the one mode with entries so far. External links: three of the
 * four modes check outbound links, so the line was spending its longest words on
 * the least distinguishing thing. SSL: one connection per run, and not what
 * anyone picks a mode for. Both still run.
 *
 * Adding to this map makes a mode's line an incomplete account of it on purpose.
 * That is a real cost — somebody reading the menu will not know the check
 * happens — so it is worth being sure the tooltip carries what the line drops.
 */
export const UNLISTED_BY_MODE: Record<string, readonly string[]> = {
  full: ['checkExternal', 'checkSsl'],
};

export const isUnlisted = (mode: string, key: string) =>
  (UNLISTED_BY_MODE[mode] || []).includes(key);

/**
 * The names of those checks, for the line under each mode in the menu.
 *
 * Empty for a mode that runs none — Functionality Testing — which the menu says
 * in words rather than printing "with " and trailing off.
 */
export const checksIncluded = (mode: string) =>
  CHECK_TOGGLES.filter(
    (c) => !isIgnored(mode, c.key) && !isUnlisted(mode, c.key)
  ).map((c) => c.label);

/**
 * What a mode's second line says, where naming its checks is not the useful
 * thing to say about it.
 *
 * Design Match is the one so far. Its checks are the same three SEO Testing
 * lists, so repeating them says nothing about why you would pick this instead —
 * what distinguishes it is the design it is measured against. The checks are
 * still named, in MODE_TITLES, which is the control's tooltip.
 */
export const MODE_SUBLINES: Record<string, string> = {
  page: 'compares live page with Figma design',
};

export const NOTIFY_LABELS: Record<string, string> = {
  off: 'Off',
  new: 'On regression',
  always: 'Every run',
};

type Patch = (id: number, patch: Record<string, unknown>) => void;

/**
 * A fixed/new issue count. Zero is deliberately muted so a non-zero number is
 * the thing that catches the eye.
 */
export function Delta({ n, kind }: { n: number | null | undefined; kind: 'fixed' | 'added' }) {
  if (n == null) return <span className="muted">—</span>;
  if (n === 0) return <span className="delta zero">0</span>;
  // `is-` prefixed, because `.fixed` on its own is a Tailwind utility — see the
  // note above `.delta.is-fixed` in dashboard.css.
  return (
    <span className={'delta is-' + kind}>
      {kind === 'added' ? '+' : '−'}
      {n}
    </span>
  );
}

/* ---------------- The verdict badge ----------------
   The fill, border and text of each state are `.pill.<state>` in dashboard.css,
   because nine other panels draw pills out of the same rules. What is here is
   the dot in front of the word: at 11px upper case, a badge's colour is a thin
   outline and a wash, and the dot is the part that survives being read across
   a table at a glance.

   `aria-hidden`, and the word stays: the state is already spelled out, and a
   screen reader announcing a bullet before it would only add noise. */

const PILL_DOT: Record<string, string> = {
  pass: 'bg-emerald-500',
  issues: 'bg-rose-500',
  error: 'bg-amber-500',
  running: 'bg-neutral-800',
  never: 'bg-neutral-400',
  paused: 'bg-neutral-400',
};

export function Pill({
  kind,
  title,
  children,
}: {
  kind: keyof typeof PILL_DOT;
  title?: string;
  children: React.ReactNode;
}) {
  return (
    <span className={'pill ' + kind} title={title}>
      <span className={'size-1.5 shrink-0 rounded-full ' + PILL_DOT[kind]} aria-hidden="true" />
      {children}
    </span>
  );
}

export function ResultPill({ s, active }: { s: Site; active: boolean }) {
  if (active) return <Pill kind="running">RUNNING</Pill>;
  if (!s.enabled) return <Pill kind="paused">PAUSED</Pill>;
  if (!s.last_run_id) return <Pill kind="never">NEVER RUN</Pill>;
  if (s.last_status === 'running') return <Pill kind="running">RUNNING</Pill>;
  if (s.last_status === 'error')
    return (
      <Pill kind="error" title={s.last_error || ''}>
        ERROR
      </Pill>
    );
  const ok = s.last_overall === 'PASS';
  const pill = <Pill kind={ok ? 'pass' : 'issues'}>{s.last_overall || '—'}</Pill>;
  return s.last_design_skipped ? (
    <span className="inline-flex flex-col items-start gap-1">
      {pill}
      <DesignSkipped />
    </span>
  ) : (
    pill
  );
}

/**
 * Said beside the result of a Design Match run that compared nothing against
 * its design. Without it the result reads as a verdict on the design: measured
 * on hf4you, "ISSUES FOUND · 1" came from a broken external link, while the
 * Figma link pointed at a single rectangle and the design was never opened.
 */
export function DesignSkipped() {
  return (
    <span
      className="text-[11px] font-semibold text-amber-700"
      title="The page was not compared against its Figma design in this run. Open Reports → Design for the reason — often the Figma link points at a single layer instead of the page's frame."
    >
      ⚠ Design not compared
    </span>
  );
}

/**
 * Max pages, edited in place. Saves on blur or Enter rather than per keystroke,
 * so typing "100" doesn't fire a save for "1" and "10" on the way. Holds its own
 * value so a background refresh mid-edit cannot swallow what is being typed.
 */
function MaxPagesInput({ site, onPatch, onBadValue }: { site: Site; onPatch: Patch; onBadValue: () => void }) {
  const stored = String(site.max_pages || 30);
  const [value, setValue] = useState(stored);
  const lastStored = useRef(stored);

  // Follow the server's value when it genuinely changes, without clobbering an
  // edit in progress.
  useEffect(() => {
    if (lastStored.current !== stored) {
      lastStored.current = stored;
      setValue(stored);
    }
  }, [stored]);

  const commit = () => {
    const n = parseInt(value, 10);
    if (!Number.isFinite(n) || n < 1 || n > 100000) {
      onBadValue();
      setValue(stored); // puts the stored value back in the box
      return;
    }
    if (n === site.max_pages) return;
    onPatch(site.id, { maxPages: n });
  };

  return (
    <>
      <input
        type="number"
        min="1"
        max="100000"
        title="Maximum pages to crawl — press Enter or click away to save"
        className="pages"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          // Enter commits without waiting for the field to lose focus.
          if (e.key === 'Enter') {
            e.preventDefault();
            e.currentTarget.blur();
          }
        }}
      />
      <span className="muted" style={{ fontSize: '11.5px' }}>
        p
      </span>
    </>
  );
}

/**
 * How many pages the crawl loads at once. A select rather than a number box:
 * the server refuses anything outside 1–8, and a list cannot offer it.
 */
const CRAWL_TAB_CHOICES = [1, 2, 3, 4, 5, 6, 7, 8];
function CrawlTabsSelect({ site, onPatch }: { site: Site; onPatch: Patch }) {
  const cur = site.crawl_tabs || 4;
  return (
    <select
      value={cur}
      title="Pages loaded at once during the crawl. Lower it if the site's server struggles; 1 crawls one page at a time."
      onChange={(e) => onPatch(site.id, { crawlTabs: Number(e.target.value) })}
    >
      {CRAWL_TAB_CHOICES.map((n) => (
        <option value={n} key={n}>
          {n === 1 ? '1 at a time' : `${n} at once`}
        </option>
      ))}
    </select>
  );
}

/**
 * The Figma design a page-mode site is compared against.
 *
 * Same commit-on-blur shape as MaxPagesInput above rather than a new pattern:
 * both are a value that belongs to the mode and is edited in place on the row.
 * The server validates the link (it must parse to a Figma file key), so a bad
 * paste comes back as a refusal with the reason rather than being stored and
 * failing later when somebody clicks Compare.
 */
function FigmaUrlInput({ site, onPatch }: { site: Site; onPatch: Patch }) {
  const stored = site.figma_url || '';
  const [value, setValue] = useState(stored);
  const lastStored = useRef(stored);

  useEffect(() => {
    if (lastStored.current !== stored) {
      lastStored.current = stored;
      setValue(stored);
    }
  }, [stored]);

  const commit = () => {
    const next = value.trim();
    if (next === stored) return;
    onPatch(site.id, { figmaUrl: next });
  };

  return (
    <input
      type="url"
      placeholder="Figma share link"
      title="The design this page is compared against — press Enter or click away to save"
      className="figma-url"
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          e.currentTarget.blur();
        }
      }}
    />
  );
}

/** Where the site row's Compare button sends you: the existing Manual QA view,
 *  already filled in. See the ?url= / ?figma= prefill in ComparePage. */
export const compareHref = (s: Site) =>
  `/compare?url=${encodeURIComponent(s.url)}` +
  (s.figma_url ? `&figma=${encodeURIComponent(s.figma_url)}` : '');

export function ModeCell({ s, onPatch, onBadValue }: { s: Site; onPatch: Patch; onBadValue: () => void }) {
  const raw = s.mode || (s.single_page ? 'single' : 'full');
  // A site saved on a mode that is no longer offered — single-page, before it
  // became Compare's — would otherwise render a select with nothing chosen.
  // db.js moves those on startup; this covers a row already in hand when it did.
  const cur = MODE_LABELS[raw] ? raw : 'full';
  const crawls = modeCrawls(cur);
  return (
    <div className="sched" title={MODE_TITLES[cur]}>
      {/* The mode carries its own check categories, so changing it here has to
          rewrite them too — otherwise a site keeps whatever it was created
          with for ever, and with the Checks column gone there is nothing left
          that could correct it. checksForMode() is the same derivation the add
          form uses, so both places agree. */}
      <select
        value={cur}
        onChange={(e) =>
          onPatch(s.id, { mode: e.target.value, ...checksForMode(e.target.value) })
        }
      >
        {Object.keys(MODE_LABELS).map((m) => (
          <option value={m} key={m}>
            {MODE_LABELS[m]}
          </option>
        ))}
      </select>
      {crawls ? <MaxPagesInput site={s} onPatch={onPatch} onBadValue={onBadValue} /> : null}
      {crawls ? <CrawlTabsSelect site={s} onPatch={onPatch} /> : null}
      {/* Both extras belong to the mode and neither applies to the other modes:
          Max pages would be a lie where nothing crawls, and a design has nothing
          to compare against where the run covers a whole site. */}
      {cur === 'page' ? <FigmaUrlInput site={s} onPatch={onPatch} /> : null}
    </div>
  );
}

export function ScheduleCell({ s, onPatch }: { s: Site; onPatch: Patch }) {
  return (
    <div className="sched">
      <select
        className="freq"
        value={s.schedule}
        onChange={(e) => onPatch(s.id, { schedule: e.target.value })}
      >
        {(['off', 'hourly', 'daily', 'weekly'] as const).map((f) => (
          <option value={f} key={f}>
            {f[0].toUpperCase() + f.slice(1)}
          </option>
        ))}
      </select>
      {s.schedule === 'weekly' ? (
        <select value={s.schedule_dow} onChange={(e) => onPatch(s.id, { scheduleDow: e.target.value })}>
          {DOW.map((d, i) => (
            <option value={i} key={d}>
              {d}
            </option>
          ))}
        </select>
      ) : null}
      {s.schedule === 'daily' || s.schedule === 'weekly' ? (
        <select value={s.schedule_hour} onChange={(e) => onPatch(s.id, { scheduleHour: e.target.value })}>
          {Array.from({ length: 24 }, (_, h) => (
            <option value={h} key={h}>
              {String(h).padStart(2, '0')}:00
            </option>
          ))}
        </select>
      ) : null}
    </div>
  );
}

export function AlertsCell({ s, onPatch }: { s: Site; onPatch: Patch }) {
  return (
    <div className="sched">
      <select
        value={s.notify || 'off'}
        title="On regression only speaks up when a version introduces something new, or the run fails."
        onChange={(e) => onPatch(s.id, { notify: e.target.value })}
      >
        {Object.entries(NOTIFY_LABELS).map(([v, label]) => (
          <option value={v} key={v}>
            {label}
          </option>
        ))}
      </select>
    </div>
  );
}
