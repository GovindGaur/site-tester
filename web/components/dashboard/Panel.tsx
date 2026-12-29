'use client';

// A card. Lifted out of DashboardPage so a panel can draw its own, which the
// Settings panel needs: it holds two unrelated credentials — the mail server and
// the Figma token — and one card containing both reads as one setting with a
// long tail rather than as two things.

import { Icon, type IconName } from '@/components/shell/Icons';

/** A card. The title is optional: an account panel's name is in the page header
 *  now, and repeating it immediately underneath only read as a mistake. A panel
 *  drawing *several* cards is the exception — there the titles are what tells
 *  them apart, and the header names the group rather than any one of them.
 *
 *  `icon` and `note` are the header's two optional halves — a tinted tile in
 *  front of the title, and a line of plain text at the far end saying what the
 *  card is for. The band itself, and the title's size, weight and casing, are
 *  `.panel h2` in dashboard.css; these two are utilities because they are
 *  additions to that band rather than a restyling of it, and `note` in
 *  particular has to undo three properties it would otherwise inherit from the
 *  label the title is set as. */
export function Panel({
  title,
  icon,
  note,
  children,
}: {
  title?: string;
  icon?: IconName;
  note?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="panel">
      {title ? (
        <h2>
          <span className="flex min-w-0 items-center gap-2.5">
            {icon ? (
              <span className="grid size-6 shrink-0 place-items-center rounded-md bg-lime-100 text-lime-800">
                <Icon name={icon} className="size-3.5" />
              </span>
            ) : null}
            <span className="truncate">{title}</span>
          </span>
          {note ? (
            <span className="text-xs font-normal tracking-normal text-neutral-500 normal-case">
              {note}
            </span>
          ) : null}
        </h2>
      ) : null}
      {children}
    </div>
  );
}
