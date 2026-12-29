'use client';

// /guide — how to work each part of the app, one section per feature.
//
// The words are in sections.ts; this file is only the layout. Each section has
// the same four headings in the same order, so a reader who has used one knows
// where to look in the next.
//
// Sections follow the sidebar's own visibility rules: a person sees the guide
// for what they can open and nothing else. That is decided inside AppShell's
// AccessProvider, which is why the body is its own component — a useAccess()
// call up here would sit above the provider and always read "signed out".

import { Fragment, useEffect, useRef, useState } from 'react';
import { LightboxProvider, useLightbox } from '@/components/Lightbox';
import { AppShell } from '@/components/shell/AppShell';
import { useAccess } from '@/components/shell/access';
import { ACCOUNT_ITEMS, NAV_GROUPS, isItemVisible, type NavItem } from '@/components/shell/nav';
import { GUIDE, type GuideSection, type GuideShot } from './sections';

// Every item, `unlisted` ones included: Trends has no sidebar row but is still
// granted and switched like one, and its section should follow the same rule.
const ITEMS = new Map<string, NavItem>(
  [...NAV_GROUPS.flatMap((g) => g.items), ...ACCOUNT_ITEMS].map((i) => [i.key, i])
);

export function GuidePage() {
  return (
    <AppShell
      active="guide"
      title="Guide"
      subtitle="How to work each part of Site Tester, step by step. Use the list on the left to jump to a feature."
    >
      <LightboxProvider>
        <GuideBody />
      </LightboxProvider>
    </AppShell>
  );
}

/** `**bold**` for on-screen labels, `code` for things you type. Nothing else. */
function Rich({ text }: { text: string }) {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return (
    <>
      {parts.map((p, i) =>
        p.startsWith('**') && p.endsWith('**') ? (
          <b key={i} className="font-semibold text-neutral-900">
            {p.slice(2, -2)}
          </b>
        ) : p.startsWith('`') && p.endsWith('`') ? (
          <code key={i} className="rounded bg-neutral-100 px-1 py-px font-mono text-[0.85em] text-neutral-800">
            {p.slice(1, -1)}
          </code>
        ) : (
          <Fragment key={i}>{p}</Fragment>
        )
      )}
    </>
  );
}

/** One screenshot under a group of steps. Click for full size.
 *
 *  A picture that fails to load is dropped rather than shown broken: the steps
 *  above it still say everything, and a fresh clone whose screenshots have not
 *  been generated should read as a guide without pictures, not a broken one. */
function Shot({ shot }: { shot: GuideShot }) {
  const lightbox = useLightbox();
  const [missing, setMissing] = useState(false);
  if (missing) return null;
  const src = '/guide-shots/' + shot.src + '.webp';
  return (
    <figure className={'m-0 mt-3 ' + (shot.narrow ? 'max-w-[240px]' : '')}>
      <button
        type="button"
        onClick={() => lightbox.open(src, shot.caption)}
        title="Click to see it full size"
        className="block w-full cursor-zoom-in rounded-lg border border-neutral-200 bg-neutral-50 p-0 shadow-sm transition-shadow hover:shadow-md"
      >
        <img
          src={src}
          alt={shot.caption}
          loading="lazy"
          onError={() => setMissing(true)}
          className="block h-auto w-full rounded-lg"
        />
      </button>
      <figcaption className="mt-1.5 text-xs text-neutral-500">{shot.caption}</figcaption>
    </figure>
  );
}

const H3 = ({ children }: { children: React.ReactNode }) => (
  <h3 className="m-0 mt-6 mb-2 text-[11px] font-bold tracking-wider text-lime-800 uppercase">{children}</h3>
);

const BULLETS = 'm-0 list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-neutral-700';

function Section({ s }: { s: GuideSection }) {
  return (
    <section id={s.id} className="scroll-mt-24 rounded-xl border border-neutral-200 bg-white px-6 py-5 max-[600px]:px-4">
      <h2 className="m-0 text-lg font-bold tracking-tight text-neutral-900">{s.title}</h2>
      <p className="m-0 mt-1.5 text-sm leading-relaxed text-neutral-600">
        <Rich text={s.what} />
      </p>

      <H3>How to work it</H3>
      <div className="space-y-4">
        {s.how.map((g, gi) => (
          <div key={gi}>
            {g.heading ? (
              <h4 className="m-0 mb-1.5 text-sm font-semibold text-neutral-900">{g.heading}</h4>
            ) : null}
            <ol className="m-0 list-decimal space-y-1.5 pl-5 text-sm leading-relaxed text-neutral-700 marker:text-neutral-400">
              {g.steps.map((step, i) => (
                <li key={i} className="pl-1">
                  <Rich text={step} />
                </li>
              ))}
            </ol>
            {g.shots?.map((shot) => <Shot key={shot.src} shot={shot} />)}
          </div>
        ))}
      </div>

      {s.get?.length ? (
        <>
          <H3>What you get</H3>
          <ul className={BULLETS}>
            {s.get.map((t, i) => (
              <li key={i}>
                <Rich text={t} />
              </li>
            ))}
          </ul>
        </>
      ) : null}

      {s.setup?.length ? (
        <>
          <H3>Before you start</H3>
          <ul className={BULLETS}>
            {s.setup.map((t, i) => (
              <li key={i}>
                <Rich text={t} />
              </li>
            ))}
          </ul>
        </>
      ) : null}

      {s.problems?.length ? (
        <>
          <H3>Common problems</H3>
          <dl className="m-0 space-y-3 text-sm leading-relaxed">
            {s.problems.map((p, i) => (
              <div key={i} className="rounded-lg bg-neutral-50 px-3.5 py-2.5">
                <dt className="font-semibold text-neutral-900">
                  <Rich text={p.q} />
                </dt>
                <dd className="m-0 mt-0.5 text-neutral-700">
                  <Rich text={p.a} />
                </dd>
              </div>
            ))}
          </dl>
        </>
      ) : null}
    </section>
  );
}

function GuideBody() {
  const access = useAccess();

  const groups = GUIDE.map((g) => ({
    ...g,
    sections: g.sections.filter((s) => {
      if (!s.navKey) return true;
      const item = ITEMS.get(s.navKey);
      return !!item && isItemVisible(item, access);
    }),
  })).filter((g) => g.sections.length > 0);

  // Jump to /guide#<id> once that section exists. The browser does this itself
  // on load, but only for elements already in the page, and most sections
  // arrive a moment later with the session that decides whether to show them.
  // Once only, so a later re-render never yanks the page away from a reader.
  const jumped = useRef(false);
  const shownIds = groups.flatMap((g) => g.sections.map((s) => s.id)).join(',');
  useEffect(() => {
    if (jumped.current) return;
    const id = decodeURIComponent(window.location.hash.slice(1));
    if (!id) {
      jumped.current = true;
      return;
    }
    const el = document.getElementById(id);
    if (el) {
      el.scrollIntoView({ block: 'start' });
      jumped.current = true;
    }
  }, [shownIds]);

  return (
    <div className="flex items-start gap-8 px-8 py-6 max-nav:px-5 max-[600px]:px-4">
      <nav
        aria-label="Guide contents"
        className="sticky top-24 hidden w-56 shrink-0 xl:block"
      >
        {groups.map((g) => (
          <div key={g.title} className="mb-4">
            <div className="mb-1 text-[11px] font-bold tracking-wider text-neutral-400 uppercase">{g.title}</div>
            <ul className="m-0 list-none space-y-0.5 p-0">
              {g.sections.map((s) => (
                <li key={s.id}>
                  <a
                    href={'#' + s.id}
                    className="block rounded-md px-2 py-1 text-[13px] leading-snug text-neutral-600 no-underline hover:bg-neutral-100 hover:text-neutral-900"
                  >
                    {s.title}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </nav>

      <div className="min-w-0 max-w-3xl flex-1 space-y-8">
        {groups.map((g) => (
          <div key={g.title} className="space-y-4">
            <h2 className="m-0 text-xs font-bold tracking-wider text-neutral-400 uppercase">{g.title}</h2>
            {g.sections.map((s) => (
              <Section key={s.id} s={s} />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
