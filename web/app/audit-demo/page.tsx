// Route: /audit-demo — a layout study of Semrush's Site Audit "Issues" tab,
// drawn with sample data. Not linked from nav.ts: it is here to be reviewed,
// not to be navigated to.
//
// No stylesheet import. Unlike /dashboard and /compare this page is Tailwind
// throughout, so the three files the root layout already loads are all it needs.

import type { Metadata } from 'next';
import { AuditDemo } from '@/components/audit/AuditDemo';

export const metadata: Metadata = { title: 'Site Audit (demo)' };

export default function Page() {
  return <AuditDemo />;
}
