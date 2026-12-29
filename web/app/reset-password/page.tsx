// Route: /reset-password — where the link in a reset email lands. Public, like
// /login: the token in the query string is the whole credential, and
// /api/auth/reset is what checks it. See proxy.ts, which waves it through.
//
// No stylesheet import: this page is Tailwind-only, unlike /login and /setup.

import type { Metadata } from 'next';
import { ResetPasswordPage } from '@/components/reset/ResetPasswordPage';

export const metadata: Metadata = { title: 'Choose a new password' };

export default function Page() {
  return <ResetPasswordPage />;
}
