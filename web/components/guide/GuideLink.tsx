// The "How to use this" link: one section of /guide, opened in a new tab.
//
// A new tab because this is read beside the work, not instead of it. Manual QA
// holds a comparison that is only in memory, and following a same-tab link
// from there to the guide would throw that result away.
//
// A link rather than a button, which also keeps it clear of dashboard.css: that
// file makes every <button> a lime pill (see the note in SeoAudit.tsx).

import { Icon } from '@/components/shell/Icons';

export function GuideLink({ section, label = 'How to use this' }: { section: string; label?: string }) {
  return (
    <a
      href={'/guide#' + section}
      target="_blank"
      rel="noopener"
      title="Opens the guide for this page in a new tab"
      className="inline-flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium whitespace-nowrap text-neutral-500 no-underline transition-colors hover:bg-neutral-100 hover:text-neutral-900"
    >
      <Icon name="help" className="size-3.5" />
      {label}
    </a>
  );
}
