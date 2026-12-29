'use client';

// The seven tabs across the top of a Semrush Site Audit, and the placeholder
// every one but Issues shows.
//
// They are buttons rather than links on purpose: this is one screen with seven
// views of the same crawl, not seven routes. Semrush puts them in the URL so a
// tab can be shared; that is worth doing when the data is real and there is
// something to share, and is left out here rather than faked.
//
// Tailwind's preflight is not loaded (see tailwind.css), so `m-0`, `list-none`
// and `p-0` below are load-bearing — without them the browser's own `ul` bullets
// and margins come through.

export const TABS = [
  { key: 'overview', label: 'Overview', blurb: 'The site health score, the error/warning/notice split, and the top issues by impact.' },
  { key: 'issues', label: 'Issues', blurb: '' },
  { key: 'crawled', label: 'Crawled Pages', blurb: 'Every crawled URL with its status, depth, issue count and load time — filterable and sortable.' },
  { key: 'statistics', label: 'Statistics', blurb: 'Crawl depth, markup use, page weight and status-code spread across the whole site.' },
  { key: 'compare', label: 'Compare Crawls', blurb: 'Two crawls side by side: what was added, what was fixed, and what did not move.' },
  { key: 'progress', label: 'Progress', blurb: 'One check plotted over every crawl, so a fix can be shown to have held.' },
  { key: 'js', label: 'JS Impact', blurb: 'What changes when JavaScript is rendered — content, links and tags the raw HTML does not carry.' },
] as const;

export type TabKey = (typeof TABS)[number]['key'];

export function AuditTabs({
  active,
  onChange,
}: {
  active: TabKey;
  onChange: (key: TabKey) => void;
}) {
  return (
    <div className="mb-4 border-b border-[var(--line)]">
      <ul className="m-0 flex list-none flex-wrap gap-1 p-0" role="tablist">
        {TABS.map((t) => {
          const on = t.key === active;
          return (
            <li key={t.key} className="m-0">
              <button
                type="button"
                role="tab"
                aria-selected={on}
                onClick={() => onChange(t.key)}
                // Two utilities for one property never share a className here —
                // Tailwind emits them in its own order, not the order typed, so
                // the active state is a ternary that yields one or the other.
                className={
                  'cursor-pointer border-0 border-b-2 bg-transparent px-3 pb-2.5 text-[13.5px] transition-colors ' +
                  (on
                    ? 'border-b-[var(--gold-ink)] font-semibold text-[var(--text)]'
                    : 'border-b-transparent font-medium text-[var(--muted)] hover:text-[var(--text)]')
                }
              >
                {t.label}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** What a tab other than Issues shows. Says what would be there rather than
 *  drawing an empty frame, so the demo cannot be mistaken for a broken tab. */
export function TabPlaceholder({ label, blurb }: { label: string; blurb: string }) {
  return (
    <div className="rounded-xl border border-dashed border-[var(--line)] bg-[var(--panel)] px-5 py-8 text-center">
      <div className="text-[13.5px] font-semibold text-[var(--text)]">{label}</div>
      <p className="mx-auto mt-1.5 mb-0 max-w-[62ch] text-[12.5px] text-[var(--muted)]">{blurb}</p>
      <p className="mt-3 mb-0 text-[11.5px] text-[var(--muted)]">Not built — this demo covers the Issues tab.</p>
    </div>
  );
}
