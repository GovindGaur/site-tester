'use client';

/* Test evidence accordion.
   A failing row's one-line detail says *that* something broke. This is the
   *where and why*: the steps the tester took, every individual thing it found
   wrong, the markup it was looking at, what the page put on the wire, and a
   screenshot with the offending element ringed in red.

   Built by lib/evidence.js on the server and rendered identically on the live
   run page and in the dashboard's history, so a failure reads the same wherever
   you meet it.

   Ported from evidenceHtml()/testEvidenceHtml() in public/assets/app.js. That
   version concatenated HTML strings and escaped every value by hand because
   everything here came off the *tested* site. As JSX the escaping is the
   renderer's job, so the esc() calls are gone and nothing is inserted as
   markup — same output, one whole class of bug removed. */

import type { Evidence as EvidenceData, EvidenceCarrier } from '@/types';
import { useLightbox } from './Lightbox';

/**
 * A URL read off the tested site, rendered as a clickable link only when it is
 * one we are willing to put in an href. Anything else — a javascript: or data:
 * URL in a menu's markup — is shown as plain text instead.
 */
function EvidenceLink({ url, cls }: { url: string; cls: string }) {
  const safe = /^https?:\/\//i.test(String(url || ''));
  return safe ? (
    <a className={cls} href={url} target="_blank" rel="noreferrer noopener">
      {url}
    </a>
  ) : (
    <span className={cls}>{url}</span>
  );
}

interface EvidenceProps {
  ev: EvidenceData | null | undefined;
  /** Overrides ev.shot — a stored run fetches its screenshot from an endpoint. */
  shotSrc?: string | null;
  /** Only changes the wording: a passing test's findings are not defects. */
  status?: string;
  /**
   * The row this evidence belongs to, promoted to be the accordion's own
   * header — so the whole issue is the thing you click.
   *
   * Without it you get the original: a "Show me where & how to fix it" pill
   * under the row. That cost a line of vertical space per issue and turned a
   * list of ninety findings into a scroll of pills, all reading identically.
   *
   * Crucially, when a header is given this component renders it *even if there
   * is no evidence to show* — a fixed issue carries none, and returning null
   * would delete the issue from the list instead of the accordion.
   */
  header?: React.ReactNode;
}

export function Evidence({ ev, shotSrc, status, header }: EvidenceProps) {
  const lightbox = useLightbox();
  if (!ev) return header ? <div className="evd-flat">{header}</div> : null;

  const shot = shotSrc || ev.shot || null;
  const passed = status === 'pass';
  const sections: React.ReactNode[] = [];

  if (ev.fix) {
    sections.push(
      <p className="evd-fix" key="fix">
        <b>Where to look:</b> {ev.fix}
      </p>
    );
  }

  if (ev.url) {
    sections.push(
      <p className="evd-url" key="url">
        On <EvidenceLink url={ev.url} cls="evd-on" />
      </p>
    );
  }

  if (ev.steps && ev.steps.length) {
    sections.push(
      <h4 key="steps-h">What the tester did</h4>,
      <ol className="evd-steps" key="steps">
        {ev.steps.map((s, i) => (
          <li className={s.ok === true ? 'ok' : s.ok === false ? 'bad' : 'info'} key={i}>
            <span className="evd-act">{s.action}</span>
            {s.result ? <span className="evd-res">{s.result}</span> : null}
          </li>
        ))}
      </ol>
    );
  }

  if (ev.findings && ev.findings.length) {
    // The builder can name this section — findings are not always defects. See
    // Trace.findingsAs() in lib/evidence.js.
    const heading = ev.findingsLabel
      ? ev.findingsLabel + ' (' + ev.findings.length + ')'
      : passed
        ? 'What it tried along the way (' + ev.findings.length + ')'
        : 'What was wrong (' + ev.findings.length + ')';
    sections.push(
      <h4 key="find-h">{heading}</h4>,
      <table className="evd-find" key="find">
        <tbody>
          {ev.findings.map((f, i) => (
            <tr key={i}>
              <td className="evd-st">{f.status || ''}</td>
              <td>
                {f.label ? <b>{f.label}</b> : null}
                {f.where ? <span className="evd-where">{f.where}</span> : null}
                {f.detail ? <span className="evd-res">{f.detail}</span> : null}
                {f.url ? <EvidenceLink url={f.url} cls="evd-link" /> : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  }

  if (ev.html && ev.html.length) {
    sections.push(
      <h4 key="html-h">The markup it was looking at</h4>,
      ...ev.html.map((h, i) => (
        <figure className="evd-code" key={'html' + i}>
          <figcaption>
            {h.label}
            {h.path ? (
              <>
                {' — '}
                <code>{h.path}</code>
              </>
            ) : null}
          </figcaption>
          <pre>
            <code>{h.code}</code>
          </pre>
        </figure>
      ))
    );
  }

  if (ev.network && ev.network.length) {
    sections.push(
      <h4 key="net-h">What the page sent</h4>,
      <table className="evd-find" key="net">
        <tbody>
          {ev.network.map((r, i) => (
            <tr key={i}>
              <td className="evd-st">{r.status}</td>
              <td>
                <b>{r.method}</b> <span className="evd-res">{r.url}</span>
                {r.body ? (
                  <pre className="evd-body">
                    <code>{r.body}</code>
                  </pre>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  }

  if (shot) {
    // Lazy, and inside a closed <details> — so nothing is fetched until the
    // accordion is actually opened. That matters for the pinpointed shot, which
    // re-opens the page in a real browser and takes a few seconds.
    const live = !!ev.pinpoint;
    const alt = live
      ? 'The page with the element this issue is about outlined in red'
      : 'The page as the tester saw it, with the element it was working on outlined in red';
    sections.push(
      <h4 key="shot-h">{live ? 'Where it is on the page' : 'What the tester saw'}</h4>,
      // Shown as a thumbnail: a dozen full-width screenshots turn the issue list
      // into a scroll. A real <a href> around it rather than a click handler
      // alone, so middle-click and "open in new tab" behave, and the full image
      // is still reachable if the lightbox never mounts.
      <a
        className="evd-shotlink"
        href={shot}
        target="_blank"
        rel="noreferrer noopener"
        title="Click to see it full size"
        key="shot"
        onClick={(e) => {
          // Ctrl/Cmd/middle-click and shift-click keep their normal meaning —
          // the href is real, so the browser can open it however the reader
          // asked.
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
          e.preventDefault();
          lightbox.open(shot, alt);
        }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img className="evd-shot" loading="lazy" src={shot} alt={alt} />
      </a>,
      <p className="evd-caption" key="shot-cap">
        Click to enlarge.{' '}
        {live
          ? 'Captured just now, so it shows the page as it is today rather than during the run. ' +
            'The element is ringed in red where it can be shown — one inside a closed panel or parked off-screen ' +
            'has no place on the page to mark, and the markup above identifies it instead.'
          : 'Captured during the run.'}
      </p>
    );
  }

  if (!sections.length) return header ? <div className="evd-flat">{header}</div> : null;

  // <details> is deliberate: it is open/closed state without any script, it
  // survives a re-render, and it prints and searches like normal text.
  return (
    <details className={'evd' + (passed ? ' evd-pass' : '') + (header ? ' evd-row' : '')}>
      <summary>
        {header ?? (passed ? 'Show me what it checked' : 'Show me where & how to fix it')}
      </summary>
      <div className="evd-body-wrap">{sections}</div>
    </details>
  );
}

/**
 * The evidence for one row, wherever it came from.
 *
 * A live run carries its screenshot inline as a data URI. A stored run fetches
 * it from the run's own endpoint: `shotKind` says which one, because a
 * functionality test's shot is indexed against the test list and a page-level
 * finding's against the crawled page list. Defaults to the test endpoint, which
 * is what the /tests view passes.
 */
export function TestEvidence({
  item,
  runId,
  status,
  header,
}: {
  item: EvidenceCarrier | null | undefined;
  runId?: number | null;
  status?: string;
  /** See Evidence's `header` — the row becomes the accordion's own control. */
  header?: React.ReactNode;
}) {
  // A header still has to reach the page when there is no evidence behind it:
  // this is the row itself, not an optional extra hanging off it.
  if (!item || !item.evidence) return header ? <div className="evd-flat">{header}</div> : null;
  const ev = item.evidence;
  let src: string | null = null;
  if (runId != null && ev.pinpoint) {
    // A page-level issue that names an element: re-opened live and ringed, so
    // you see the thing itself rather than the page it sits on.
    src =
      '/api/runs/' + encodeURIComponent(runId) + '/issues/shot?key=' + encodeURIComponent(item.key || '');
  } else if (ev.hasShot && runId != null && item.slot != null && (item.slot >= 0 || item.shotKind === 'design')) {
    const kind = item.shotKind || 'tests';
    src = '/api/runs/' + encodeURIComponent(runId) + '/' + kind + '/' + encodeURIComponent(item.slot) + '/shot';
  }
  return (
    <Evidence
      ev={ev}
      shotSrc={src}
      status={status !== undefined ? status : item.status}
      header={header}
    />
  );
}
