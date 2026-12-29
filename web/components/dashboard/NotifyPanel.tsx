'use client';

import { useCallback, useEffect, useState } from 'react';
import { api, errorText, send } from '@/lib/api';
import { AlertsCell } from './SiteCells';
import { Field, SectionHeading } from './Field';
import { useToast } from '@/components/Toasts';
import type { NotifySettings, Site } from '@/types';

/**
 * Whether a new review comment posts to the webhook. Its own switch rather than
 * something folded into the per-site Alerts column: a run alert and somebody
 * writing a comment are different events, and a team that wants one may well not
 * want the other.
 *
 * Rendered in both the Alerts panel (where notification settings live) and the
 * Reviews panel (where you are when the question occurs to you). Both read and
 * write the one setting, so they can never disagree.
 */
export function ReviewNotifyChips({
  on,
  configured,
  heading,
  onSet,
}: {
  on: boolean;
  configured: boolean;
  heading: string;
  onSet: (on: boolean) => void;
}) {
  const chip = (val: boolean, label: string) => (
    <button
      type="button"
      className={'chip' + (!!on === val ? ' on' : '')}
      onClick={() => onSet(val)}
    >
      {label}
    </button>
  );
  return (
    <>
      <SectionHeading>{heading}</SectionHeading>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, maxWidth: 820, flexWrap: 'wrap' }}>
        <div className="chips">
          {chip(true, 'Yes')}
          {chip(false, 'No')}
        </div>
        <span className="muted" style={{ fontSize: '12.5px' }}>
          {/* These name sidebar items, so they carry the sidebar's wording — no
              emoji, since the nav draws its own icons now. */}
          {!configured
            ? 'No webhook is set up yet, so nothing is sent either way — add one under Alerts.'
            : on
              ? 'Every new comment on a review is posted to your Slack/Teams/Discord webhook.'
              : 'Comments are collected silently — the count on Visual feedback is how you find them.'}
        </span>
      </div>
    </>
  );
}

export function NotifyPanel({
  sites,
  onPatchSite,
}: {
  sites: Site[];
  onPatchSite: (id: number, patch: Record<string, unknown>) => void;
}) {
  const toast = useToast();
  const [d, setD] = useState<NotifySettings | null>(null);
  const [error, setError] = useState('');
  const [hook, setHook] = useState('');
  const [dash, setDash] = useState('');
  const [testing, setTesting] = useState(false);

  const load = useCallback(async () => {
    try {
      const data = await api<NotifySettings>('/api/notify/settings');
      setD(data);
      setHook('');
      setDash(data.dashboardUrl || '');
    } catch (e) {
      setError(errorText(e));
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  if (error) return <div className="muted">Could not load alert settings: {error}</div>;
  if (!d) return <>Loading…</>;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const body: Record<string, unknown> = { dashboardUrl: dash };
    // Only send the webhook when something was typed, so saving the dashboard
    // link on its own does not clear a configured hook.
    if (hook.trim()) body.webhookUrl = hook.trim();
    try {
      await send('/api/notify/settings', 'POST', body);
      toast('Alert settings saved.', true);
      await load();
    } catch (err) {
      toast(errorText(err));
    }
  }

  async function sendTest() {
    setTesting(true);
    try {
      await send('/api/notify/test', 'POST');
      toast('Test alert sent — check the channel.', true);
    } catch (err) {
      toast(errorText(err));
    }
    setTesting(false);
  }

  async function setReviewComments(on: boolean) {
    try {
      await send('/api/notify/settings', 'POST', { reviewComments: on });
      await load();
    } catch (err) {
      toast(errorText(err));
    }
  }

  return (
    <>
      <p style={{ margin: '0 0 14px', maxWidth: 760, fontSize: 13 }}>
        {d.configured ? (
          <>
            <span className="pill pass">CONNECTED</span> Alerts go to <code>{d.webhookHint}</code>
            {d.fromEnvironment ? (
              <span className="muted">
                {' '}
                (set by <code>NOTIFY_WEBHOOK_URL</code>, so it cannot be edited here)
              </span>
            ) : null}
          </>
        ) : (
          <>
            <span className="pill paused">NOT SET UP</span> Scheduled runs currently record their
            findings and tell nobody.
          </>
        )}
      </p>
      <p className="muted" style={{ margin: '0 0 14px', maxWidth: 760, fontSize: '12.5px' }}>
        Paste an incoming-webhook URL from Slack, Microsoft Teams, Discord or Google Chat. The right
        message format is chosen from the URL, so there is nothing else to pick. Then set{' '}
        <b>Alerts</b> on each site to decide when it speaks up.
      </p>
      <form
        className="add"
        id="notifyForm"
        onSubmit={save}
        style={{ maxWidth: 760, flexDirection: 'column', alignItems: 'stretch' }}
      >
        <Field
          id="nfHook"
          label="Webhook URL (https)"
          placeholder="https://hooks.slack.com/services/…"
          value={hook}
          onChange={setHook}
        />
        <Field
          id="nfDash"
          label="Dashboard link to include in alerts"
          placeholder="http://localhost:3000/dashboard"
          value={dash}
          onChange={setDash}
        />
        <div style={{ display: 'flex', gap: 8 }}>
          <button type="submit">Save</button>
          {d.configured ? (
            <button type="button" className="ghost" disabled={testing} onClick={sendTest}>
              {testing ? 'Sending…' : 'Send a test alert'}
            </button>
          ) : null}
        </div>
      </form>

      <ReviewNotifyChips
        on={d.reviewComments}
        configured={d.configured}
        heading="Review comments"
        onSet={setReviewComments}
      />

      <SectionHeading>When each site alerts</SectionHeading>
      <table style={{ maxWidth: 760 }}>
        <thead>
          <tr>
            <th>Site</th>
            <th>Alerts</th>
          </tr>
        </thead>
        <tbody>
          {sites.map((s) => (
            <tr key={s.id}>
              <td className="sname">{s.name}</td>
              <td>
                <AlertsCell s={s} onPatch={onPatchSite} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="muted" style={{ fontSize: '12.5px', margin: '14px 0 0', maxWidth: 760 }}>
        <b>On regression</b> is the useful default: it messages you when a version introduces
        something new, or when a run fails outright — and stays quiet when a run is clean or only
        fixes things. <b>Every run</b> is for a site you want confirmation on either way.
      </p>
    </>
  );
}
