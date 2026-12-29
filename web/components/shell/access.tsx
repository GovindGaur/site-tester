'use client';

// Who is looking, and what is switched on — readable from anywhere inside the
// shell.
//
// The sidebar could work this out from its own props, and does. This exists for
// the handful of controls that sit *inside* a page but belong to a feature the
// menu can switch off: "Save to library" on a site's test case, "Create sheet"
// in a site's version history. Both are four levels down a table row, and
// threading a flag through SiteRow → SiteExpansions → TestRows would put an
// access argument in the signature of every component in between, none of which
// has any other reason to know about roles.
//
// Same shape as useToast() and useDialog() elsewhere in here: a provider at the
// top, a hook at the point of use.

import { createContext, useContext, useMemo } from 'react';
import type { NavAccess } from './nav';

export interface Access extends NavAccess {
  /** Is this feature switched on install-wide? Keys are lib/features.js's. */
  featureOn: (key: string) => boolean;
  /**
   * May this account use the area at all — switched on *and* held? The question
   * a control inside a page actually has, since either answer hides it.
   */
  can: (key: string) => boolean;
}

// Signed out, and nothing switched off. A control rendered outside the provider
// gets the cautious half of that (no super admin powers) and the permissive half
// for features (they read as on) — which is the right way round, because a
// feature that is actually off has the API refusing it either way, whereas
// wrongly showing an admin control would be a menu that lies.
const AccessContext = createContext<Access>({
  isSuperAdmin: false,
  hidden: [],
  permissions: [],
  featureOn: () => true,
  can: () => false,
});

export function AccessProvider({
  isSuperAdmin,
  hidden,
  permissions = [],
  children,
}: NavAccess & { children: React.ReactNode }) {
  // Keyed on the joined lists rather than the arrays themselves: the session
  // object is rebuilt on every poll of the dashboard, so new array identities
  // arrive every couple of seconds and would re-render every consumer with them.
  const key = hidden.join(',') + '|' + permissions.join(',');
  const value = useMemo<Access>(
    () => ({
      isSuperAdmin,
      hidden,
      permissions,
      featureOn: (feature) => !hidden.includes(feature),
      // A super admin holds every grantable area, so `permissions` already
      // reads as all of them — see permissionsFor() in lib/features.js. No
      // special case needed here.
      can: (feature) => !hidden.includes(feature) && permissions.includes(feature),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [isSuperAdmin, key]
  );
  return <AccessContext.Provider value={value}>{children}</AccessContext.Provider>;
}

export const useAccess = () => useContext(AccessContext);
