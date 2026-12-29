'use client';

// The app's toast. Top-right, 5 seconds, red left border unless the caller says
// the news is good.
//
// Lived under components/dashboard/ while the dashboard was the only page that
// raised one. /compare reported its one failure — a report that would not
// download — through window.alert() instead, which is a different shape of
// message for the same kind of news, so this moved up here and that alert
// became a toast.
//
// They sit in a container rather than each pinning itself to the same corner.
// Every toast was `position: fixed` at one spot, so a second one landed exactly
// on top of the first and hid it — which went unnoticed while almost nothing
// raised a toast, and became obvious as soon as the inline site controls
// started confirming their saves. See `.toasts` in styles/theme.css for the
// placement.
//
// `aria-live` because a message that appears in a corner and leaves after five
// seconds is invisible to a screen reader otherwise. "polite" so it waits for a
// gap rather than interrupting.

import { createContext, useCallback, useContext, useRef, useState } from 'react';

export type ToastFn = (msg: string, ok?: boolean) => void;

const ToastContext = createContext<ToastFn>(() => {});

export const useToast = () => useContext(ToastContext);

interface Toast {
  id: number;
  msg: string;
  ok: boolean;
}

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const nextId = useRef(0);

  const toast = useCallback<ToastFn>((msg, ok = false) => {
    const id = ++nextId.current;
    setToasts((prev) => [...prev, { id, msg, ok }]);
    setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 5000);
  }, []);

  return (
    <ToastContext.Provider value={toast}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div className={'toast' + (t.ok ? ' ok' : '')} key={t.id}>
            {t.msg}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}
