'use client';

// Test cases, for a single site and for the shared library. Both use the same
// form so the add box and the inline editor can never drift apart — which is
// exactly why public/dashboard.html built them from one testCaseForm() string.

import { useCallback, useEffect, useState } from 'react';
import { api, errorText, send } from '@/lib/api';
import { useDialog } from '@/components/Dialog';
import { useAccess } from '@/components/shell/access';
import { useToast } from '@/components/Toasts';
import type { TestCase, TestCaseInput, TestKind } from '@/types';

export interface FormValues {
  title: string;
  mode: string;
  value: string;
  target: string;
  url: string;
  cs: boolean;
  steps: string;
  expected: string;
}

export const emptyForm = (): FormValues => ({
  title: '',
  mode: 'contains',
  value: '',
  target: 'all_pages',
  url: '',
  cs: false,
  steps: '',
  expected: '',
});

const formFor = (t: TestCase): FormValues => ({
  title: t.title || '',
  mode: t.rule_mode || 'contains',
  value: t.rule_value || '',
  target: t.rule_target || 'all_pages',
  url: t.rule_url || '',
  cs: !!t.rule_case_sensitive,
  steps: t.steps || '',
  expected: t.expected || '',
});

/** Throws with the message the person reading it should see. */
export function readTestCaseForm(v: FormValues, kind: TestKind): TestCaseInput {
  const title = v.title.trim();
  if (!title) throw new Error('Give the test case a name');
  if (kind === 'manual') {
    return { kind: 'manual', title, steps: v.steps.trim(), expected: v.expected.trim() };
  }
  const value = v.value.trim();
  if (!value) throw new Error('Enter the text to look for');
  const target = v.target.trim() || 'all_pages';
  if (target === 'url' && !v.url.trim()) throw new Error('Enter the page this test should check');
  return {
    kind: 'auto',
    title,
    ruleMode: v.mode.trim() || 'contains',
    ruleValue: value,
    ruleTarget: target,
    ruleUrl: v.url.trim(),
    ruleCaseSensitive: v.cs,
  };
}

/** The add/edit form. `onAdd` is omitted in the editor, which supplies its own buttons. */
export function TestCaseForm({
  kind,
  values,
  onChange,
  onAdd,
}: {
  kind: TestKind;
  values: FormValues;
  onChange: (v: FormValues) => void;
  onAdd?: () => void;
}) {
  const set = <K extends keyof FormValues>(k: K, val: FormValues[K]) =>
    onChange({ ...values, [k]: val });
  const auto = kind === 'auto';

  return (
    <div className="tcform">
      <div className="tcrow">
        <input
          type="text"
          className="tcgrow"
          placeholder={
            auto
              ? "Test name — e.g. 'Footer shows the right phone number'"
              : "Test name — e.g. 'Checkout with a real card'"
          }
          value={values.title}
          onChange={(e) => set('title', e.target.value)}
        />
        {!auto && onAdd ? (
          <button type="button" onClick={onAdd}>
            + Add
          </button>
        ) : null}
      </div>
      {auto ? (
        <div className="tcrow">
          <select value={values.mode} onChange={(e) => set('mode', e.target.value)}>
            <option value="contains">Page must contain</option>
            <option value="not_contains">Page must NOT contain</option>
          </select>
          <input
            type="text"
            className="tcgrow"
            placeholder="Text to look for"
            value={values.value}
            onChange={(e) => set('value', e.target.value)}
          />
          <select value={values.target} onChange={(e) => set('target', e.target.value)}>
            <option value="all_pages">on every crawled page</option>
            <option value="url">on one specific page</option>
          </select>
          {/* Show the URL box only when the rule is pinned to a single page. */}
          <input
            type="text"
            placeholder="/contact-us"
            style={{ display: values.target === 'url' ? 'block' : 'none', flex: '0 1 190px' }}
            value={values.url}
            onChange={(e) => set('url', e.target.value)}
          />
          <label className="chk">
            <input type="checkbox" checked={values.cs} onChange={(e) => set('cs', e.target.checked)} />{' '}
            Match case
          </label>
          {onAdd ? (
            <button type="button" onClick={onAdd}>
              + Add
            </button>
          ) : null}
        </div>
      ) : (
        <div className="tcrow">
          <textarea
            className="tcgrow"
            placeholder="Steps (optional) — what should the tester do?"
            value={values.steps}
            onChange={(e) => set('steps', e.target.value)}
          />
          <textarea
            className="tcgrow"
            placeholder="Expected result (optional)"
            value={values.expected}
            onChange={(e) => set('expected', e.target.value)}
          />
        </div>
      )}
    </div>
  );
}

/** Human-readable summary of what an automated rule actually asserts. */
function RuleText({ t }: { t: TestCase }) {
  if (t.kind !== 'auto') {
    return t.expected ? <>{t.expected}</> : <span className="muted">Manual check</span>;
  }
  const where = t.rule_target === 'url' ? t.rule_url || '' : 'every crawled page';
  const verb = t.rule_mode === 'not_contains' ? 'must NOT contain' : 'must contain';
  return (
    <span className="rule">
      {where} {verb} <code>{t.rule_value || ''}</code>
      {t.rule_case_sensitive ? <span className="muted"> (case-sensitive)</span> : null}
    </span>
  );
}

/**
 * The tabs pick which kind you are working with, so the list below them shows
 * that kind only. Without this the tab reads as a filter that does nothing.
 */
function OtherKindHint({ tests, kind }: { tests: TestCase[]; kind: TestKind }) {
  const n = tests.filter((t) => t.kind !== kind).length;
  if (!n) return null;
  const other = kind === 'auto' ? 'manual checklist item' : 'automatic check';
  return (
    <p className="muted" style={{ fontSize: 12, margin: '8px 0 0' }}>
      {n} {other}
      {n === 1 ? '' : 's'} hidden — switch tab above to see {n === 1 ? 'it' : 'them'}.
    </p>
  );
}

function KindTabs({ kind, onPick }: { kind: TestKind; onPick: (k: TestKind) => void }) {
  return (
    <div className="kindtabs">
      <button
        type="button"
        className={kind === 'auto' ? 'on' : undefined}
        onClick={() => onPick('auto')}
      >
        ⚙ Automatic check
      </button>
      <button
        type="button"
        className={kind === 'manual' ? 'on' : undefined}
        onClick={() => onPick('manual')}
      >
        ✍ Manual checklist item
      </button>
    </div>
  );
}

interface ListProps {
  tests: TestCase[];
  kind: TestKind;
  library: boolean;
  onChanged: () => void | Promise<void>;
  /** Set while a row is open in the inline editor — the dashboard must not re-render over it. */
  onEditing: (open: boolean) => void;
  onApply?: (testId: number) => void;
}

function TestRows({ tests, kind, library, onChanged, onEditing, onApply }: ListProps) {
  const toast = useToast();
  const { confirm } = useDialog();
  // "Save to library" is the one button in a site's row that reaches out of the
  // dashboard: the library spans every site, so it belongs to whoever was given
  // the Test library area — and it goes away entirely if that area is switched
  // off. Both are enforced on POST /api/tests/:id/save-to-library, so this only
  // keeps the row from offering a click that could only come back refused.
  const canUseLibrary = useAccess().can('library');
  const [editing, setEditing] = useState<number | null>(null);
  const [form, setForm] = useState<FormValues>(emptyForm);

  useEffect(() => onEditing(editing !== null), [editing, onEditing]);

  if (!tests.length) {
    const what =
      kind === 'manual' ? 'manual checklist items' : kind === 'auto' ? 'automatic checks' : 'test cases';
    return (
      <tr>
        <td colSpan={4} className="empty">
          {library ? 'No ' + what + ' in the library yet — add one above.' : 'No ' + what + ' yet — add one above.'}
        </td>
      </tr>
    );
  }

  async function save(t: TestCase) {
    try {
      await send('/api/tests/' + t.id, 'PATCH', readTestCaseForm(form, t.kind));
      toast('Test case updated.', true);
      setEditing(null);
      await onChanged();
    } catch (err) {
      toast(errorText(err));
    }
  }

  async function toggle(t: TestCase) {
    try {
      await send('/api/tests/' + t.id, 'PATCH', { enabled: !t.enabled });
      await onChanged();
      // Decides whether the next run executes this case at all, and the only
      // other sign is an ON/OFF pill changing shade in a long list.
      toast('“' + t.title + '” switched ' + (t.enabled ? 'off.' : 'on.'), true);
    } catch (err) {
      toast(errorText(err));
    }
  }

  async function saveToLibrary(t: TestCase) {
    try {
      await send('/api/tests/' + t.id + '/save-to-library', 'POST');
      toast('Saved to the shared library.', true);
    } catch (err) {
      toast(errorText(err));
    }
  }

  async function remove(t: TestCase) {
    // What goes with it depends on the kind, and the difference is not
    // cosmetic: manual_results.test_case_id cascades from test_cases(id), so a
    // checklist item takes every tick ever recorded against it. An automatic
    // check does not — run_issues rows are keyed by text rather than by test
    // case, so what those runs reported is left as it stands.
    const ok = await confirm({
      title: 'Delete “' + t.title + '”?',
      body: library
        ? 'It goes from the library. Copies already applied to sites are left alone.'
        : t.kind === 'manual'
          ? 'It stops being checked here, and every result ticked off against it in past runs goes with it.'
          : 'It stops being checked here. Runs already recorded keep what they reported.',
      confirmLabel: 'Delete test case',
      danger: true,
    });
    if (!ok) return;
    try {
      await api('/api/tests/' + t.id, { method: 'DELETE' });
      await onChanged();
    } catch (err) {
      toast(errorText(err));
    }
  }

  return (
    <>
      {tests.map((t) =>
        editing === t.id ? (
          // Turn the row into the add-form, prefilled. Reuses TestCaseForm so the
          // editor and the add form can never drift apart. The form's own
          // "+ Add" is not rendered here — it would create a duplicate rather
          // than save the edit.
          <tr key={t.id}>
            <td colSpan={4}>
              <TestCaseForm kind={t.kind} values={form} onChange={setForm} />
              <div className="acts" style={{ justifyContent: 'flex-start', marginTop: 10 }}>
                <button className="sm" onClick={() => save(t)}>
                  Save changes
                </button>
                <button className="ghost sm" onClick={() => setEditing(null)}>
                  Cancel
                </button>
              </div>
            </td>
          </tr>
        ) : (
          <tr key={t.id}>
            <td className="sname">
              {t.title}
              {t.kind === 'manual' && t.steps ? <div className="surl">{t.steps}</div> : null}
            </td>
            <td>
              <span className={'tctype ' + t.kind}>{t.kind === 'auto' ? 'AUTOMATIC' : 'MANUAL'}</span>
            </td>
            <td>
              <RuleText t={t} />
            </td>
            <td>
              <div className="acts">
                <button
                  className="ghost sm"
                  onClick={() => {
                    setForm(formFor(t));
                    setEditing(t.id);
                  }}
                >
                  Edit
                </button>
                {library ? (
                  <button className="ghost sm" onClick={() => onApply?.(t.id)}>
                    Apply to sites…
                  </button>
                ) : (
                  <>
                    <button className="ghost sm" onClick={() => toggle(t)}>
                      {t.enabled ? 'Disable' : 'Enable'}
                    </button>
                    {canUseLibrary ? (
                      <button className="ghost sm" onClick={() => saveToLibrary(t)}>
                        Save to library
                      </button>
                    ) : null}
                  </>
                )}
                <button className="danger sm" onClick={() => remove(t)}>
                  Delete
                </button>
              </div>
            </td>
          </tr>
        )
      )}
    </>
  );
}

const TABLE_HEAD = (
  <thead>
    <tr>
      <th>Test case</th>
      <th>Type</th>
      <th>Rule / expected</th>
      <th style={{ textAlign: 'right' }}>Actions</th>
    </tr>
  </thead>
);

/* ---------------- A site's test-case manager, inside its expanded row ---------------- */

export function SiteTests({
  siteId,
  onEditing,
}: {
  siteId: number;
  onEditing: (open: boolean) => void;
}) {
  const toast = useToast();
  const [kind, setKind] = useState<TestKind>('auto');
  const [tests, setTests] = useState<TestCase[] | null>(null);
  const [error, setError] = useState('');
  const [form, setForm] = useState<FormValues>(emptyForm);

  const load = useCallback(async () => {
    try {
      const { tests } = await api<{ tests: TestCase[] }>('/api/sites/' + siteId + '/tests');
      setTests(tests);
    } catch (e) {
      setError(errorText(e));
    }
  }, [siteId]);

  useEffect(() => {
    load();
  }, [load]);

  if (error) return <div className="muted">Could not load test cases: {error}</div>;
  if (!tests) return <>Loading test cases…</>;

  async function add() {
    try {
      await send('/api/sites/' + siteId + '/tests', 'POST', readTestCaseForm(form, kind));
      setForm(emptyForm());
      await load();
      toast('Test case added.', true);
    } catch (err) {
      toast(errorText(err));
    }
  }

  return (
    <>
      <KindTabs
        kind={kind}
        onPick={(k) => {
          setKind(k);
          setForm(emptyForm());
        }}
      />
      <TestCaseForm kind={kind} values={form} onChange={setForm} onAdd={add} />
      <p className="muted" style={{ fontSize: 12, margin: '10px 0 0' }}>
        {kind === 'auto'
          ? 'Runs automatically on every version, alongside the built-in tests.'
          : 'Appears as a checklist to tick off after each version — the tool never runs it.'}
      </p>
      <table style={{ marginTop: 14 }}>
        {TABLE_HEAD}
        <tbody>
          <TestRows
            tests={tests.filter((t) => t.kind === kind)}
            kind={kind}
            library={false}
            onChanged={load}
            onEditing={onEditing}
          />
        </tbody>
      </table>
      <OtherKindHint tests={tests} kind={kind} />
    </>
  );
}

/* ---------------- The shared library panel ---------------- */

export function LibraryPanel({
  sites,
  onApplied,
  onEditing,
}: {
  sites: { id: number; name: string }[];
  onApplied: () => void | Promise<void>;
  onEditing: (open: boolean) => void;
}) {
  const toast = useToast();
  const { chooseMany } = useDialog();
  const [kind, setKind] = useState<TestKind>('auto');
  const [tests, setTests] = useState<TestCase[] | null>(null);
  const [error, setError] = useState('');
  const [form, setForm] = useState<FormValues>(emptyForm);

  const load = useCallback(async () => {
    try {
      const { tests } = await api<{ tests: TestCase[] }>('/api/library');
      setTests(tests);
      setError('');
    } catch (e) {
      setError(errorText(e));
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function add() {
    try {
      await send('/api/library', 'POST', readTestCaseForm(form, kind));
      setForm(emptyForm());
      await load();
      toast('Test case added.', true);
    } catch (err) {
      toast(errorText(err));
    }
  }

  async function applyToSites(testId: number) {
    if (!sites.length) {
      toast('Add a site first.');
      return;
    }
    // Ticked, not typed. window.prompt() can only hand back a string, so this
    // printed the sites as a numbered list to read and asked for their numbers
    // back, comma-separated, or the word "all". Picking two of nine sites meant
    // counting rows in a dialog you could not scroll independently; a mistyped
    // number quietly picked a different site, and a stray character resolved to
    // undefined and was dropped by the filter with nothing said. The numbering
    // was positional too, so it changed under you as sites were added.
    const test = tests?.find((t) => t.id === testId);
    const chosen = await chooseMany({
      title: 'Apply to which sites?',
      body: test ? '“' + test.title + '” is copied onto each site you pick.' : undefined,
      choices: sites.map((s) => ({ id: String(s.id), name: s.name })),
      // All of them, which is what the old prompt defaulted its answer to.
      initial: sites.map((s) => String(s.id)),
      confirmLabel: 'Apply',
    });
    if (!chosen) return;
    const siteIds = chosen.map(Number);
    try {
      const { applied, skipped = [] } = await send<{ applied: string[]; skipped: string[] }>(
        '/api/library/' + testId + '/apply',
        'POST',
        { siteIds }
      );
      // Name the sites: the library list looks identical afterwards (the template
      // stays put), and the sites table is hidden while this panel is open, so
      // without this the action appears to have done nothing.
      const parts: string[] = [];
      if (applied.length) parts.push('Added to ' + applied.join(', '));
      if (skipped.length) parts.push('already on ' + skipped.join(', ') + ' — not duplicated');
      toast(parts.join('. ') + '.', applied.length > 0);
      await onApplied();
    } catch (err) {
      toast(errorText(err));
    }
  }

  return (
    <div className="body">
      <p className="muted" style={{ margin: '0 0 14px', fontSize: 13 }}>
        Reusable test cases. Applying one copies it onto the sites you pick — the copy is
        independent, so editing it there won&apos;t change the template.
      </p>
      <div id="libForm">
        <KindTabs
          kind={kind}
          onPick={(k) => {
            setKind(k);
            setForm(emptyForm());
          }}
        />
        <TestCaseForm kind={kind} values={form} onChange={setForm} onAdd={add} />
      </div>
      <table style={{ marginTop: 14 }}>
        {TABLE_HEAD}
        <tbody id="libRows">
          {error ? (
            <tr>
              <td colSpan={4} className="muted">
                {error}
              </td>
            </tr>
          ) : !tests ? null : (
            <TestRows
              tests={tests.filter((t) => t.kind === kind)}
              kind={kind}
              library
              onChanged={load}
              onEditing={onEditing}
              onApply={applyToSites}
            />
          )}
        </tbody>
      </table>
      <div id="libHint">{tests ? <OtherKindHint tests={tests} kind={kind} /> : null}</div>
    </div>
  );
}
