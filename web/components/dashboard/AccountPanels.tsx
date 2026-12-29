'use client';

// Users, which areas of the app are switched on, your own password and the full
// test-case catalogue.

import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { api, errorText, send } from '@/lib/api';
import { Stamp, StampHint } from '@/components/Stamp';
import { AdminPasswordInput } from './AdminPasswordInput';
import { FIELD_SURFACE, SectionHeading } from './Field';
import { useDialog } from '@/components/Dialog';
import { useAccess } from '@/components/shell/access';
import { Icon } from '@/components/shell/Icons';
import { NAV_GROUPS, type NavItem } from '@/components/shell/nav';
import { useToast } from '@/components/Toasts';
import type { AllTestsResponse, TestCase, UserRow, UsersResponse } from '@/types';

/* ---------------- Users ---------------- */

// The sidebar's own wording for a grant key, since a grant *is* a sidebar item.
// Built from NAV_GROUPS rather than written out again, so renaming an item in
// one place renames it here too.
const NAV_ITEMS = new Map(NAV_GROUPS.flatMap((g) => g.items).map((i) => [i.key, i]));
const areaLabel = (key: string) => NAV_ITEMS.get(key)?.label ?? key;

/** "Automated QA only" / "Alerts" / "3 areas" — the same phrasing everywhere.
 *  The base area is named through areaLabel() like every other one, so it
 *  follows a rename in nav.ts instead of being spelled out here as well. */
function accessSummary(keys: string[]) {
  if (!keys.length) return `${areaLabel('dashboard')} only`;
  if (keys.length === 1) return areaLabel(keys[0]);
  return keys.length + ' areas';
}

export function UsersPanel() {
  // No useZone() here any more: both date columns are <Stamp>s, and Stamp
  // subscribes to the UK/India switch itself. See the note in Stamp.tsx.
  const toast = useToast();
  const { confirm } = useDialog();
  const [d, setD] = useState<UsersResponse | null>(null);
  const [error, setError] = useState('');
  const [newUser, setNewUser] = useState('');
  const [newPass, setNewPass] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newRole, setNewRole] = useState('user');
  const [newPerms, setNewPerms] = useState<string[]>([]);
  // Which row swapped its buttons for a password box, and what has been typed.
  const [setPwFor, setSetPwFor] = useState<number | null>(null);
  const [pwValue, setPwValue] = useState('');
  const pwRef = useRef<HTMLInputElement>(null);
  // Which row is open in the access/email editor, and its unsaved values. Held
  // here rather than in the row so a background reload cannot discard an edit
  // half-made.
  const [editFor, setEditFor] = useState<number | null>(null);
  const [editEmail, setEditEmail] = useState('');
  const [editPerms, setEditPerms] = useState<string[]>([]);

  // Is there anything in the editor that has not been saved? Compared against
  // the stored row rather than tracked as a flag, so ticking an area and
  // unticking it again reads as no change — which is what it is.
  const editRow = d?.users.find((u) => u.id === editFor) ?? null;
  const editDirty =
    !!editRow &&
    (editEmail.trim() !== (editRow.email ?? '') ||
      editPerms.join(',') !== editRow.permissions.join(','));

  /**
   * Shut the editor, asking first if that would throw work away.
   *
   * Toggling an area is one click and looks like it has taken effect — the chip
   * fills in — so leaving without saving is easy to do by accident and silent
   * when it happens. This is the one guard: Cancel, Close, and opening a
   * different row all come through here.
   */
  const closeEditor = useCallback(
    async (next: number | null = null) => {
      if (editDirty) {
        const ok = await confirm({
          title: 'Discard the changes to ' + (editRow?.username ?? 'this account') + '?',
          body: 'What you have changed here has not been saved yet.',
          confirmLabel: 'Discard changes',
          cancelLabel: 'Keep editing',
          danger: true,
        });
        if (!ok) return false;
      }
      setEditFor(next);
      return true;
    },
    [confirm, editDirty, editRow]
  );

  /** Open a row's editor, prefilled from what is stored against it. */
  async function openEditor(u: UserRow) {
    if (editFor === u.id) {
      await closeEditor();
      return;
    }
    if (editFor !== null && !(await closeEditor(null))) return;
    setEditEmail(u.email ?? '');
    setEditPerms(u.permissions);
    setEditFor(u.id);
  }

  const load = useCallback(async () => {
    try {
      // Read from the list response rather than the cached login role, so it
      // stays right if this account was demoted since sign-in.
      setD(await api<UsersResponse>('/api/users'));
      setError('');
    } catch (e) {
      setError(errorText(e));
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (setPwFor != null) pwRef.current?.focus();
  }, [setPwFor]);

  async function addUser(e: React.FormEvent) {
    e.preventDefault();
    try {
      const role = d?.isSuperAdmin ? newRole : 'user';
      await send('/api/users', 'POST', {
        username: newUser.trim(),
        password: newPass,
        email: newEmail.trim(),
        role,
        // Sent even for a super admin, who does not need them: it costs nothing,
        // and it means a later demotion lands on the areas that were chosen here
        // rather than on none.
        permissions: newPerms,
      });
      setNewUser('');
      setNewPass('');
      setNewEmail('');
      setNewRole('user');
      setNewPerms([]);
      await load();
      toast(
        role === 'superadmin'
          ? 'Super admin added — they can reach everything.'
          : `User added with access to ${accessSummary(newPerms).toLowerCase()}.`,
        true
      );
    } catch (err) {
      toast(errorText(err));
    }
  }

  // Email and access save together: they are one editor, and one round trip
  // means a clash on the address cannot leave the grants applied on their own.
  async function saveEdit(u: UserRow) {
    try {
      await send('/api/users/' + u.id, 'PATCH', {
        email: editEmail.trim(),
        permissions: editPerms,
      });
      setEditFor(null);
      await load();
      toast(`${u.username} now has access to ${accessSummary(editPerms).toLowerCase()}.`, true);
    } catch (err) {
      // Leave the editor open with the values intact, so a rejected address can
      // be corrected without retyping the rest.
      toast(errorText(err));
    }
  }

  async function savePassword(uid: number) {
    try {
      const r = await send<{ username: string }>('/api/users/' + uid + '/password', 'POST', {
        password: pwValue,
      });
      toast(
        'Password set for ' +
          r.username +
          '. Give it to them directly — it is not stored anywhere readable. ' +
          'They can also reset it themselves from the sign-in page.',
        true
      );
      setSetPwFor(null);
      setPwValue('');
      await load();
    } catch (err) {
      // Keep the box open with the value intact so the rule can be satisfied
      // without retyping everything.
      toast(errorText(err));
      pwRef.current?.focus();
    }
  }

  async function toggleActive(uid: number, enabled: boolean) {
    try {
      await send('/api/users/' + uid, 'PATCH', { enabled });
      await load();
    } catch (err) {
      toast(errorText(err));
    }
  }

  // Takes the row, not just its id: naming the account is the whole point of a
  // confirmation on a table where every row's Delete button looks identical.
  async function remove(u: UserRow) {
    const ok = await confirm({
      title: 'Delete ' + u.username + '?',
      body: 'The account goes and any session it currently holds is ended.',
      confirmLabel: 'Delete user',
      danger: true,
    });
    if (!ok) return;
    try {
      await api('/api/users/' + u.id, { method: 'DELETE' });
      await load();
    } catch (err) {
      toast(errorText(err));
    }
  }

  // Promote or demote another account. Reloads either way, so the dropdown goes
  // back if the server refuses — for example when it would leave no active
  // super admin.
  async function setRole(uid: number, role: string) {
    try {
      await send('/api/users/' + uid, 'PATCH', { role });
      toast('Role updated.', true);
    } catch (err) {
      toast(errorText(err));
    }
    await load();
  }

  const isSuperAdmin = !!d?.isSuperAdmin;

  return (
    <div className="body">
      {/* Two sections rather than a form floating above a table with nothing to
          say where one ends and the other begins. Same headings the Alerts and
          Google Sheets panels use to separate theirs. */}
      <SectionHeading>Add an account</SectionHeading>

      {/* Five controls, every one of them named. It was four unlabelled boxes
          with placeholders standing in for labels and two labelled controls
          beside them — the same complaint the add-a-site form had, and the same
          fix: a .fieldset per control with its name above it. Access gets the
          full width because six chips need it, and it is the one control here
          whose value is worth reading at a glance.

          required/minlength so an empty or too-short entry is caught inline by
          the browser rather than by a round trip that answers with a bare rule. */}
      <form className="add adduser" id="userForm" onSubmit={addUser}>
        <div className="fieldset au-name">
          <label className="fieldset-label" htmlFor="newUser">
            Username
          </label>
          <input
            type="text"
            id="newUser"
            placeholder="jane.doe"
            autoComplete="off"
            required
            minLength={3}
            maxLength={40}
            value={newUser}
            onChange={(e) => setNewUser(e.target.value)}
          />
        </div>
        <div className="fieldset au-pass">
          <label className="fieldset-label" htmlFor="newPass">
            Password
          </label>
          <AdminPasswordInput
            id="newPass"
            className="adminpw"
            placeholder="At least 6 characters"
            required
            minLength={6}
            value={newPass}
            onChange={(e) => setNewPass(e.target.value)}
            style={{ width: '100%', padding: '9px 11px', ...FIELD_SURFACE }}
          />
        </div>
        {/* What this account will sign in with, and where its reset link goes —
            so it is required and has to be unique. `type=email` so the browser
            catches a malformed address before the round trip does. */}
        <div className="fieldset au-email">
          <label className="fieldset-label" htmlFor="newEmail">
            Email <span className="fieldset-note">they sign in with this</span>
          </label>
          <input
            type="email"
            id="newEmail"
            placeholder="jane@example.com"
            autoComplete="off"
            required
            maxLength={200}
            value={newEmail}
            onChange={(e) => setNewEmail(e.target.value)}
          />
        </div>
        {/* Revealed only for a super admin. */}
        {isSuperAdmin ? (
          <div className="fieldset au-role">
            <label className="fieldset-label" htmlFor="newRole">
              Role
            </label>
            <select id="newRole" value={newRole} onChange={(e) => setNewRole(e.target.value)}>
              <option value="user">User</option>
              <option value="superadmin">Super admin</option>
            </select>
          </div>
        ) : null}
        <div className="fieldset au-access">
          <span className="fieldset-label">
            Access{' '}
            <span className="fieldset-note">
              click to add or remove — the dashboard always comes with the account
            </span>
          </span>
          {/* A super admin reaches everything, so there is nothing to pick for
              one — the control would only be a lie you could click. */}
          {newRole === 'superadmin' ? (
            <span className="muted" style={{ fontSize: '12.5px', paddingTop: 4 }}>
              All areas, including the three only a super admin can reach.
            </span>
          ) : (
            <AreaChips
              id="newAccess"
              grantable={d?.grantable ?? []}
              hidden={d?.hiddenMenu ?? []}
              value={newPerms}
              onChange={setNewPerms}
            />
          )}
        </div>
        <div className="au-go">
          <button type="submit">+ Add user</button>
        </div>
      </form>
      {/* Seven columns of short values. The address sits under the username, the
          way a site's URL sits under its name in the sites table, rather than
          taking a column of its own.
          Wrapped so the card keeps its shape and the table scrolls sideways
          within it — the same treatment the sites table gets. Without it the
          four action buttons wrapped onto three lines and every row grew to
          match the tallest one. */}
      <SectionHeading>Accounts</SectionHeading>
      <div className="tablewrap tablewrap-users">
      <table>
        <thead>
          <tr>
            <th>Username</th>
            <th>Role</th>
            <th>Access</th>
            <th>
              Created
              <StampHint />
            </th>
            <th>
              Last sign-in
              <StampHint />
            </th>
            <th style={{ textAlign: 'right' }}>Actions</th>
          </tr>
        </thead>
        <tbody id="userRows">
          {error ? (
            <tr>
              <td colSpan={6} className="muted">
                {error}
              </td>
            </tr>
          ) : !d ? null : (
            d.users.map((u) => {
              const superAdmin = u.role === 'superadmin';
              return (
                <Fragment key={u.id}>
                {/* `urow` marks an account's own row, so the editor that opens
                    underneath can be told apart from it. */}
                <tr className="urow">
                  <td className="sname">
                    {u.username}
                    {u.id === d.me ? <span className="muted"> (you)</span> : null}
                    {/* Only the exception. A Status column spent its width
                        telling you ACTIVE on every row, which is the case you
                        never look for — and the one case you do look for now
                        sits against the name instead of in a middle column. */}
                    {u.is_active ? null : (
                      <span className="pill paused" style={{ marginLeft: 8 }}>
                        DISABLED
                      </span>
                    )}
                    {u.email ? <div className="surl">{u.email}</div> : null}
                  </td>
                  <td>
                    {/* Only a super admin can change roles, and only via a control
                        that cannot strand the system with nobody able to action a
                        reset request. */}
                    {isSuperAdmin ? (
                      <select value={u.role} onChange={(e) => setRole(u.id, e.target.value)}>
                        <option value="user">User</option>
                        <option value="superadmin">Super admin</option>
                      </select>
                    ) : superAdmin ? (
                      <span className="pill pass">SUPER ADMIN</span>
                    ) : (
                      <span className="muted">User</span>
                    )}
                  </td>
                  <td>
                    <AccessCell
                      permissions={u.permissions}
                      superAdmin={superAdmin}
                      hidden={d.hiddenMenu}
                    />
                  </td>
                  {/* The day, with the full timestamp on hover. The second an
                      account was created is not what anybody scans this column
                      for, and spelling it out cost ~60px of a table that has to
                      fit four action buttons. */}
                  <td className="muted">
                    <Stamp iso={u.created_at} form="day" />
                  </td>
                  {/* Whole-second precision, and the "3h ago" on the hover: a
                      sign-in column is read to answer "is this account still in
                      use", and a date answers that where "16d ago" makes you do
                      the arithmetic against today. */}
                  <td className="muted whitespace-nowrap">
                    <Stamp iso={u.last_login_at} fallback="never" />
                  </td>
                  <td>
                    <div className="acts">
                      {setPwFor === u.id ? (
                        // Done in place rather than with a prompt() so the value is
                        // masked and the row keeps its context.
                        <>
                          <AdminPasswordInput
                            ref={pwRef}
                            placeholder="New password (min 6)"
                            value={pwValue}
                            onChange={(e) => setPwValue(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                savePassword(u.id);
                              } else if (e.key === 'Escape') {
                                e.preventDefault();
                                setSetPwFor(null);
                              }
                            }}
                            style={{
                              flex: '0 1 190px',
                              minWidth: 140,
                              padding: '6px 10px',
                              fontSize: '12.5px',
                              ...FIELD_SURFACE,
                            }}
                          />
                          <button className="sm" onClick={() => savePassword(u.id)}>
                            Save
                          </button>
                          <button className="ghost sm" onClick={() => setSetPwFor(null)}>
                            Cancel
                          </button>
                        </>
                      ) : (
                        /* Two buttons, not four. Disabling and deleting moved
                           into the editor: they belong to the account rather
                           than to the list, four buttons in a row pushed this
                           table past the width of a laptop screen, and a Delete
                           in a dense row of identical grey buttons is a click
                           away from an accident. */
                        <>
                          {isSuperAdmin ? (
                            <button className="ghost sm" onClick={() => openEditor(u)}>
                              {editFor === u.id ? 'Close' : 'Edit'}
                            </button>
                          ) : null}
                          {/* Own password goes through the Password page, which
                              asks for the current one first — so no reset button
                              on your own row. */}
                          {isSuperAdmin && u.id !== d.me ? (
                            <button
                              className="ghost sm"
                              onClick={() => {
                                setPwValue('');
                                setSetPwFor(u.id);
                              }}
                            >
                              Password
                            </button>
                          ) : null}
                        </>
                      )}
                    </div>
                  </td>
                </tr>
                {/* The editor gets a row of its own rather than squeezing into
                    the Actions cell: an email field and an area picker need the
                    width, and the row above keeps saying who is being edited. */}
                {editFor === u.id ? (
                  <tr className="uedit">
                    <td colSpan={6}>
                      <div className="ueditbox">
                        <h4>
                          Editing {u.username}
                          {/* Said out loud, because a filled-in chip looks like
                              it has already taken effect. Without this the only
                              sign that anything is pending was the Save button
                              looking the same as it always does. */}
                          {editDirty ? <span className="udirty">Unsaved changes</span> : null}
                        </h4>
                        <div className="ueditgrid">
                          <div className="fieldset">
                            <label className="fieldset-label" htmlFor={'email' + u.id}>
                              Email <span className="fieldset-note">they sign in with this</span>
                            </label>
                            <input
                              type="email"
                              id={'email' + u.id}
                              placeholder="jane@example.com"
                              autoComplete="off"
                              required
                              maxLength={200}
                              value={editEmail}
                              onChange={(e) => setEditEmail(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  saveEdit(u);
                                } else if (e.key === 'Escape') {
                                  e.preventDefault();
                                  closeEditor();
                                }
                              }}
                            />
                          </div>
                          <div className="fieldset">
                            <span className="fieldset-label">
                              Access{' '}
                              <span className="fieldset-note">
                                click to add or remove — the dashboard and their own password
                                always come with the account
                              </span>
                            </span>
                            {superAdmin ? (
                              <span className="muted" style={{ fontSize: '12.5px', paddingTop: 4 }}>
                                A super admin reaches every area, so there is nothing to pick.
                                Change the role to User first to give them a specific set.
                              </span>
                            ) : (
                              <AreaChips
                                grantable={d.grantable}
                                hidden={d.hiddenMenu}
                                value={editPerms}
                                onChange={setEditPerms}
                              />
                            )}
                          </div>
                        </div>
                        {/* Save on the right, where the eye lands after filling
                            the fields in. The two that act on the account
                            rather than on this form sit off on the left, away
                            from it — and neither is offered for the account you
                            are signed in as, which the API refuses anyway. */}
                        <div className="ueditfoot">
                          <div className="ueditfoot-danger">
                            {u.id === d.me ? null : (
                              <>
                                <button
                                  className="ghost sm"
                                  onClick={() => toggleActive(u.id, !u.is_active)}
                                >
                                  {u.is_active ? 'Disable account' : 'Enable account'}
                                </button>
                                <button className="danger sm" onClick={() => remove(u)}>
                                  Delete account
                                </button>
                              </>
                            )}
                          </div>
                          <button className="ghost sm" onClick={() => closeEditor()}>
                            {editDirty ? 'Discard' : 'Cancel'}
                          </button>
                          {/* Disabled until there is something to save, so the
                              button itself says whether anything is pending. */}
                          <button className="sm" disabled={!editDirty} onClick={() => saveEdit(u)}>
                            Save changes
                          </button>
                        </div>
                      </div>
                    </td>
                  </tr>
                ) : null}
                </Fragment>
              );
            })
          )}
        </tbody>
      </table>
      </div>
    </div>
  );
}

/**
 * The areas, as chips you toggle. One control for both the add form and a row's
 * editor, so the two cannot drift apart.
 *
 * Chips rather than a dialog: there are six of them and they fit, so a modal
 * would be a click and a context switch to answer a question that can be
 * answered in place — and with the chips on screen you can see what an account
 * holds while you change it.
 *
 * Only areas that are switched on are offered. An area that is off under Menu &
 * access is not a choice today — granting it would change nothing anybody could
 * see — so it is not put up as one.
 *
 * What it is *not* is a filter on the value. `offerable` decides which chips are
 * drawn; the rebuild below still runs over the whole of `grantable`, so a grant
 * an account already holds for a switched-off area survives an edit it has no
 * chip in. Rebuilding over the drawn chips instead would quietly drop that grant
 * the moment any other chip was clicked, and the save would make it permanent.
 *
 * Rebuilding rather than pushing onto the old value also keeps it in sidebar
 * order however the chips are clicked. The server sorts it too
 * (sanitisePermissions), so that only stops the button order jumping about
 * between a save and the reload after it.
 */
function AreaChips({
  id,
  grantable,
  hidden,
  value,
  onChange,
}: {
  id?: string;
  grantable: string[];
  hidden: string[];
  value: string[];
  onChange: (next: string[]) => void;
}) {
  const offerable = grantable.filter((key) => !hidden.includes(key));
  // Six chips with none of them filled in said nothing about what they were, or
  // what clicking one would do. This spells the answer out in the words the
  // sidebar uses, and it is the resulting menu rather than a count — "3 areas"
  // told you how many and not which.
  //
  // Held grants for switched-off areas are left out: this line is what the
  // person will actually see on their menu, and those will not be on it.
  const willSee = value.filter((key) => !hidden.includes(key));
  const willGet = [areaLabel('dashboard'), ...willSee.map(areaLabel)].join(', ');
  // Only reachable for an account that was granted an area before it was
  // switched off — nothing here can add one now. The grant is real and comes
  // back with the area, so it is explained rather than hidden.
  const offGranted = value.filter((key) => hidden.includes(key));

  return (
    <>
    {offerable.length ? (
      <div className="chips" id={id}>
        {offerable.map((key) => {
          const on = value.includes(key);
          return (
            <button
              key={key}
              type="button"
              className={'chip' + (on ? ' on' : '')}
              aria-pressed={on}
              title={NAV_ITEMS.get(key)?.hint}
              onClick={() =>
                onChange(grantable.filter((k) => (k === key ? !on : value.includes(k))))
              }
            >
              {areaLabel(key)}
            </button>
          );
        })}
      </div>
    ) : (
      // Every grantable area switched off at once. Rare, but an empty gap where
      // the chips were reads as a page that failed to load rather than as a
      // decision somebody made — so it says which screen undoes it.
      <p className="chipsum" id={id}>
        No areas are switched on, so there is nothing to give beyond the
        dashboard. Turn one back on under <b>Menu &amp; access</b>.
      </p>
    )}
    <p className="chipsum">
      Will see: <b>{willGet}</b>
      {willSee.length ? '' : ' — nothing else on the menu.'}
      {offGranted.length ? (
        <span className="chipsum-warn">
          {' '}
          {offGranted.map(areaLabel).join(' and ')}{' '}
          {offGranted.length > 1 ? 'are' : 'is'} switched off for everyone under Menu &amp; access,
          so {offGranted.length > 1 ? 'they' : 'it'} will not appear until that changes. The{' '}
          {offGranted.length > 1 ? 'grants are' : 'grant is'} kept.
        </span>
      ) : null}
    </p>
    </>
  );
}

/**
 * What an account may reach, as chips. Three at most in the table — a row is a
 * row, and six chips in one cell stops being readable — with the rest behind a
 * `+n` whose tooltip names them.
 *
 * A granted area that is switched off install-wide is shown struck through: the
 * grant is real and will come back with the area, but it does nothing today, and
 * a plain chip would have you wondering why they cannot see it.
 */
function AccessCell({
  permissions,
  superAdmin,
  hidden,
}: {
  permissions: string[];
  superAdmin: boolean;
  hidden: string[];
}) {
  if (superAdmin) {
    return (
      <span className="muted" style={{ fontSize: '12.5px' }}>
        All areas
      </span>
    );
  }
  if (!permissions.length) {
    return (
      <span className="muted" style={{ fontSize: '12.5px' }}>
        {areaLabel('dashboard')} only
      </span>
    );
  }
  const shown = permissions.slice(0, 3);
  const rest = permissions.slice(shown.length);
  return (
    <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', alignItems: 'center' }}>
      {shown.map((key) => {
        const off = hidden.includes(key);
        return (
          <span
            key={key}
            className={off ? 'tag off' : 'tag'}
            title={off ? areaLabel(key) + ' — switched off under Menu & access' : areaLabel(key)}
          >
            {areaLabel(key)}
          </span>
        );
      })}
      {rest.length ? (
        <span className="muted" style={{ fontSize: '12.5px' }} title={rest.map(areaLabel).join(', ')}>
          +{rest.length}
        </span>
      ) : null}
    </div>
  );
}

/* ---------------- Menu & access ----------------
 *
 * Switch whole areas of the app off. Not a per-person permission list: one
 * install, one decision, and it applies to the super admin who made it as much
 * as to anybody else — "we don't use this here" rather than "you may not".
 *
 * Nothing is deleted. The sites, the runs, the library and every stored review
 * stay exactly where they are, and turning the switch back on restores the area
 * with its data intact. What goes is the way in and the endpoints behind it
 * (see lib/features.js), which is why a bookmark into a switched-off area comes
 * back with a refusal rather than a half-drawn page.
 *
 * "The way in" is usually the sidebar item, but not always: Trends and Tests
 * are buttons on a site row, and their switches take those away instead. The
 * rows here come from NAV_GROUPS either way — an `unlisted` item is in that
 * list for exactly this reason, so the two cases need no branch. See nav.ts.
 */

export function MenuPanel({
  hidden,
  onChanged,
}: {
  hidden: string[];
  onChanged: (hidden: string[]) => void;
}) {
  const toast = useToast();
  // Which row is mid-save, so a slow round trip cannot be double-clicked into
  // two conflicting writes.
  const [saving, setSaving] = useState<string | null>(null);

  async function setShown(item: NavItem, shown: boolean) {
    const next = shown ? hidden.filter((k) => k !== item.key) : [...hidden, item.key];
    setSaving(item.key);
    try {
      // Take the server's list rather than the one just computed: it drops
      // anything it does not recognise, and the sidebar should show what was
      // actually stored, not what was asked for.
      const d = await send<{ hidden: string[] }>('/api/menu', 'POST', { hidden: next });
      onChanged(d.hidden);
      toast(item.label + (shown ? ' is back on the menu.' : ' is switched off for everyone.'), true);
    } catch (err) {
      toast(errorText(err));
    } finally {
      setSaving(null);
    }
  }

  return (
    <>
      <p className="muted" style={{ margin: '0 0 16px', maxWidth: 760, fontSize: '12.5px' }}>
        Switching an area off takes it away for <b>everyone</b>, including you, and refuses its API
        — a stale link into it answers with a refusal instead of an empty page. Most areas go from
        the sidebar; <b>Trends</b> and <b>Tests</b> are buttons on a site row, and go from there.
        Nothing is deleted: turn it back on and it returns with its data as it was.
      </p>

      {NAV_GROUPS.map((group) => (
        <Fragment key={group.title}>
          <SectionHeading>{group.title}</SectionHeading>
          <table style={{ maxWidth: 820 }}>
            <thead>
              <tr>
                <th>Area</th>
                <th style={{ width: 190 }}>On the menu</th>
              </tr>
            </thead>
            <tbody>
              {group.items.map((item) => {
                const shown = !hidden.includes(item.key);
                return (
                  <tr key={item.key}>
                    <td>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <Icon name={item.icon} />
                        <b>{item.label}</b>
                      </div>
                      <div className="muted" style={{ fontSize: '12.5px', marginTop: 2 }}>
                        {item.hint}
                      </div>
                    </td>
                    <td>
                      {/* The three that are not switchable say so rather than
                          offering a disabled control: Automated QA is the page
                          this panel lives on, Users is how another super admin
                          gets appointed, and this panel is the only way back from a
                          switch. Hiding any of them would strand the last
                          admin. The API refuses them too — see HIDEABLE in
                          lib/features.js — so this is the reason, not the rule. */}
                      {item.hideable ? (
                        <div className="chips">
                          <button
                            type="button"
                            className={'chip' + (shown ? ' on' : '')}
                            disabled={saving === item.key}
                            onClick={() => setShown(item, true)}
                          >
                            On
                          </button>
                          <button
                            type="button"
                            className={'chip' + (shown ? '' : ' on')}
                            disabled={saving === item.key}
                            onClick={() => setShown(item, false)}
                          >
                            Off
                          </button>
                        </div>
                      ) : (
                        <span className="muted" style={{ fontSize: '12.5px' }}>
                          Always on
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Fragment>
      ))}

      <p className="muted" style={{ fontSize: '12.5px', margin: '18px 0 0', maxWidth: 760 }}>
        Separate from a person&rsquo;s role: a plain user only ever sees the dashboard and their own
        password, whatever is switched on here. Use <b>Users</b> to change who is a super admin.
      </p>
    </>
  );
}

/* ---------------- Change your own password ---------------- */

export function PasswordPanel() {
  const toast = useToast();
  const [cur, setCur] = useState('');
  const [next, setNext] = useState('');

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    try {
      await send('/api/auth/password', 'POST', { currentPassword: cur, newPassword: next });
      setCur('');
      setNext('');
      toast('Password updated. Other devices have been signed out.', true);
    } catch (err) {
      toast(errorText(err));
    }
  }

  const style: React.CSSProperties = { flex: '0 1 210px', padding: '9px 11px', ...FIELD_SURFACE };

  return (
    <div className="body">
      <form className="add" id="pwForm" onSubmit={submit}>
        <input
          type="password"
          id="curPw"
          placeholder="Current password"
          autoComplete="current-password"
          style={style}
          value={cur}
          onChange={(e) => setCur(e.target.value)}
        />
        <input
          type="password"
          id="newPw"
          placeholder="New password (min 6)"
          autoComplete="new-password"
          style={style}
          value={next}
          onChange={(e) => setNext(e.target.value)}
        />
        <button type="submit">Update password</button>
        <span className="muted" style={{ fontSize: '12.5px' }}>
          Signs out your other devices.
        </span>
      </form>
    </div>
  );
}

/* ---------------- The full test-case catalogue ---------------- */

function ruleSummary(t: TestCase): React.ReactNode {
  if (t.kind === 'manual')
    return t.expected ? 'Expect: ' + t.expected : <span className="muted">Manual check</span>;
  const where = t.rule_target === 'url' ? t.rule_url || '' : 'every page';
  const mode = t.rule_mode === 'not_contains' ? 'must NOT contain' : 'must contain';
  return (
    <>
      Text on {where} {mode} &quot;{t.rule_value || ''}&quot;
      {t.rule_case_sensitive ? <span className="muted"> (case sensitive)</span> : null}
    </>
  );
}

function Section({
  title,
  note,
  headers,
  children,
}: {
  title: string;
  note: React.ReactNode;
  headers: string[];
  children: React.ReactNode;
}) {
  return (
    <>
      <SectionHeading>{title}</SectionHeading>
      {note ? (
        <p className="muted" style={{ margin: '0 0 10px', fontSize: '12.5px' }}>
          {note}
        </p>
      ) : null}
      <table>
        <thead>
          <tr>
            {headers.map((h) => (
              <th key={h}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </>
  );
}

export function AllTestsPanel() {
  const [d, setD] = useState<AllTestsResponse | null>(null);
  const [error, setError] = useState('');
  // Whether there is still a Tests button to send people to. This panel and the
  // per-site test cases are separate areas — this one is `allTests`, the button
  // is the Test library's — so "add them from the Tests button" is only true
  // advice while that area is on and held. See FEATURES in lib/features.js.
  const canAddTests = useAccess().can('library');

  useEffect(() => {
    api<AllTestsResponse>('/api/test-cases/all')
      .then(setD)
      .catch((e) => setError(errorText(e)));
  }, []);

  if (error) return <div className="muted">Could not load test cases: {error}</div>;
  if (!d) return <>Loading…</>;

  return (
    <>
      <p className="muted" style={{ margin: 0, fontSize: 13 }}>
        Every check this tool performs. The built-in suite runs on every site automatically; the rest
        are your own additions.
      </p>

      <Section
        title={'Built-in suite (' + d.builtin.length + ')'}
        note={
          <>
            Runs on every site in <b>Full Crawl</b> and <b>Functionality Testing</b> mode, in this
            order. A check that finds nothing to test on your site reports SKIP rather than failing.
          </>
        }
        headers={['#', 'Test case', 'Area', 'What it does']}
      >
        {d.builtin.map((t, i) => (
          <tr key={i}>
            <td className="muted" style={{ width: 34 }}>
              {i + 1}
            </td>
            <td className="sname">{t.name}</td>
            <td>
              <span className="pill never">{t.group}</span>
            </td>
            <td className="muted">{t.what}</td>
          </tr>
        ))}
      </Section>

      <Section
        title={'Per-page checks (' + d.pageChecks.length + ')'}
        note={
          <>
            Applied to every page found during a <b>Full Crawl</b>. Each finding becomes one issue in
            the version comparison.
          </>
        }
        headers={['Check', 'What it does']}
      >
        {d.pageChecks.map((c, i) => (
          <tr key={i}>
            <td className="sname">{c.name}</td>
            <td className="muted">{c.what}</td>
          </tr>
        ))}
      </Section>

      <Section
        title={'Your test cases (' + d.custom.length + ')'}
        note={
          d.custom.length ? (
            <>
              Added per site. <b>Auto</b> cases are evaluated during the run; <b>manual</b> ones
              appear on the run checklist for a person to mark off.
            </>
          ) : canAddTests ? (
            <>
              None yet — add them from the <b>Tests</b> button on a site row.
            </>
          ) : (
            <>
              None yet. They are added per site from the <b>Tests</b> button on its row, which is
              part of the <b>Test library</b> area.
            </>
          )
        }
        headers={['Site', 'Test case', 'Type', 'Rule / expected', 'Status']}
      >
        {d.custom.map((t) => (
          <tr key={t.id}>
            <td className="sname">{t.site_name}</td>
            <td>{t.title}</td>
            <td>
              <span className={'pill ' + (t.kind === 'auto' ? 'pass' : 'never')}>
                {t.kind.toUpperCase()}
              </span>
            </td>
            <td className="muted">{ruleSummary(t)}</td>
            <td>
              {t.enabled ? (
                <span className="pill pass">ON</span>
              ) : (
                <span className="pill paused">OFF</span>
              )}
            </td>
          </tr>
        ))}
      </Section>

      <Section
        title={'Shared library (' + d.library.length + ')'}
        note={
          d.library.length ? (
            'Templates. These never run on their own — applying one copies it onto the sites you pick.'
          ) : (
            <>
              Empty — save a test case to the library from a site’s test list, or add one under{' '}
              <b>Test library</b>.
            </>
          )
        }
        headers={['Template', 'Type', 'Rule / expected']}
      >
        {d.library.map((t) => (
          <tr key={t.id}>
            <td>{t.title}</td>
            <td>
              <span className={'pill ' + (t.kind === 'auto' ? 'pass' : 'never')}>
                {t.kind.toUpperCase()}
              </span>
            </td>
            <td className="muted">{ruleSummary(t)}</td>
          </tr>
        ))}
      </Section>
    </>
  );
}
