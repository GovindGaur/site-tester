// Route: /dashboard — every site you look after, and the runs behind them.

import type { Metadata } from 'next';
import '@/styles/dashboard.css';
import { DashboardPage } from '@/components/dashboard/DashboardPage';

export const metadata: Metadata = { title: 'Automated QA' };

export default function Page() {
  return <DashboardPage />;
}
