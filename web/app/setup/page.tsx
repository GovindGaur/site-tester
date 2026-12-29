// Route: /setup — where proxy.ts sends you when no account exists yet.
// The endpoint behind it closes permanently once one does.

import type { Metadata } from 'next';
import '@/styles/setup.css';
import { SetupPage } from '@/components/setup/SetupPage';

export const metadata: Metadata = { title: 'First-run setup' };

export default function Page() {
  return <SetupPage />;
}
