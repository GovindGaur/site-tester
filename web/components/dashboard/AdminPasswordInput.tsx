'use client';

// Fields where an admin types *somebody else's* password.
//
// A real type=password makes Chrome offer to save it into the signed-in admin's
// own password manager, filed under whatever text it can scrape nearby — wrong
// credential, wrong account. Masking with CSS keeps the value hidden on screen
// without the browser ever seeing a credential field. Falls back to a genuine
// password input where that CSS isn't supported, since a visible password is the
// worse failure.
//
// The support test runs in an effect rather than during render: this page is
// prerendered to a static file, where there is no CSS object to ask, and the
// fallback is the safe answer to start from either way.

import { useEffect, useState } from 'react';

export function useMaskedPasswordSupported() {
  const [ok, setOk] = useState(false);
  useEffect(() => {
    setOk(!!(window.CSS && CSS.supports && CSS.supports('-webkit-text-security', 'disc')));
  }, []);
  return ok;
}

// ComponentPropsWithRef rather than InputHTMLAttributes so callers can hold a
// ref — the Users panel focuses the box it just swapped a row's buttons for.
type Props = Omit<React.ComponentPropsWithRef<'input'>, 'type'>;

export function AdminPasswordInput({ className, ...rest }: Props) {
  const masked = useMaskedPasswordSupported();
  return (
    <input
      {...rest}
      type={masked ? 'text' : 'password'}
      className={[className, masked ? 'maskedpw' : null].filter(Boolean).join(' ') || undefined}
      autoComplete="off"
      autoCapitalize="off"
      spellCheck={false}
      data-lpignore="true"
      data-1p-ignore=""
      data-form-type="other"
    />
  );
}
