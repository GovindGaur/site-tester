'use client';

// /audit-demo — the Semrush Site Audit "Issues" screen, rebuilt with sample data.
//
// It exists to be looked at and argued with before any of it is folded into the
// real SeoAudit.tsx, which is why it is a route of its own and imports nothing
// from the dashboard but the app frame. Nothing here talks to the API, so it
// renders identically whether or not a run exists, and it cannot break the
// dashboard by being wrong.
//
// The figures are from a real crawl of a site none of this touches — see
// sample.ts, which also explains why the category chips add up to more than the
// total and why some checks have no issues at all.

import { useState } from 'react';
import { AppShell } from '@/components/shell/AppShell';
import { AuditTabs, TabPlaceholder, TABS, type TabKey } from './AuditTabs';
import { IssuesBoard } from './IssuesBoard';
import { CRAWL } from './sample';

// Formatted here rather than with toLocaleString, which resolves against the
// host's locale — and would therefore disagree between the server render and the
// browser's, which React reports as a hydration error.
const withCommas = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

/** One fact from the crawl, as the strip above the tabs shows it. */
function Fact({ label, value }: { label?: string; value: React.ReactNode }) {
  return (
    <span className="flex items-center gap-1.5 whitespace-nowrap">
      {label ? <span className="text-[var(--muted)]">{label}</span> : null}
      <span className="font-medium text-[var(--text)]">{value}</span>
    </span>
  );
}

export function AuditDemo() {
  const [tab, setTab] = useState<TabKey>('issues');
  const current = TABS.find((t) => t.key === tab);

  return (
    <AppShell
      // Matches no item in nav.ts on purpose: this is not a menu destination, so
      // nothing in the sidebar should light up as though it were.
      active="audit-demo"
      title="Site Audit"
      subtitle="A layout study against Semrush's Issues tab. The figures are sample data — nothing here is crawled."
    >
      {/* Wide enough for the whole filter row to sit on one line on a desktop,
          with room to spare — at 1240 it came to within a few pixels and broke.
          Past this the rows only get longer without getting easier to read, and
          the sparkline column drifts away from the text it belongs to. */}
      <div className="max-w-[1320px]">
        {/* ---- What was crawled ---- */}
        <div className="mb-3 flex flex-wrap items-center gap-x-5 gap-y-1.5 text-[12.5px]">
          <Fact value={CRAWL.domain} />
          <Fact label="Updated:" value={CRAWL.updated} />
          <Fact value={CRAWL.device} />
          <Fact label="JS rendering:" value={CRAWL.javascript} />
          <Fact
            label="Pages crawled:"
            value={`${withCommas(CRAWL.crawled)}/${withCommas(CRAWL.limit)}`}
          />
        </div>

        <AuditTabs active={tab} onChange={setTab} />

        {tab === 'issues' ? (
          <IssuesBoard />
        ) : (
          <TabPlaceholder label={current?.label ?? ''} blurb={current?.blurb ?? ''} />
        )}
      </div>
    </AppShell>
  );
}
