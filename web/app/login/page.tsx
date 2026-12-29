// Route: /login — where proxy.ts sends you when there is no session.

import type { Metadata } from 'next';
import '@/styles/login.css';
import { LoginPage } from '@/components/login/LoginPage';

export const metadata: Metadata = { title: 'Sign in' };

export default function Page() {
  return <LoginPage />;
}
